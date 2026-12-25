/**
 * Install/remove the Codex PostModelRequest hook that feeds the DSH spool.
 *
 * This deliberately only edits its own handler in $CODEX_HOME/hooks.json. The
 * plugin must not call install() until the user has explicitly approved the
 * one-time computer-operation / configuration step. Codex separately requires
 * the user to review and trust a changed hook.
 */
import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeRoot, dirsFor } from '../hook/codex-hook.mjs';

export const HOOK_BASENAME = 'codex-hook.mjs';
const SOURCE_HOOK = fileURLToPath(new URL('../hook/codex-hook.mjs', import.meta.url));

export function codexHomeFromEnv(env = process.env) {
  return env.CODEX_HOME ? join(env.CODEX_HOME) : join(homedir(), '.codex');
}

export function installedHookScript(dshHome) {
  return join(bridgeRoot(dshHome), HOOK_BASENAME);
}

export function hooksJsonPath(codexHome = codexHomeFromEnv()) {
  return join(codexHome, 'hooks.json');
}

/** Prefer an actual Node executable over the DSH Electron binary. */
export function findNodeExecutable(env = process.env) {
  if (env.DSH_QUOTA_HANDOFF_NODE && existsSync(env.DSH_QUOTA_HANDOFF_NODE)) return env.DSH_QUOTA_HANDOFF_NODE;
  if (/^node(?:\.exe)?$/i.test(process.execPath.split(/[\\/]/).pop() ?? '')) return process.execPath;
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const name of process.platform === 'win32' ? ['node.exe', 'node.cmd'] : ['node']) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'node';
}

function quote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

export function commandForHook(nodeExecutable, dshHome) {
  return `${quote(nodeExecutable)} ${quote(installedHookScript(dshHome))} ${quote(dshHome)}`;
}

function commandHandler(nodeExecutable, dshHome) {
  const handler = { type: 'command', command: commandForHook(nodeExecutable, dshHome), timeout: 15 };
  if (process.platform === 'win32') {
    // Codex's Windows session shell is PowerShell. A quoted executable needs &.
    const args = [nodeExecutable, installedHookScript(dshHome), dshHome];
    handler.commandWindows = `& ${args.map((arg) => `'${String(arg).replace(/'/g, "''")}'`).join(' ')}`;
  }
  return handler;
}

function readHookDoc(file) {
  if (!existsSync(file)) return { doc: { hooks: {} }, existed: false };
  const raw = readFileSync(file, 'utf8');
  let doc;
  try { doc = JSON.parse(raw); } catch (error) {
    const wrapped = new Error(`Codex hooks.json is not valid JSON: ${error?.message ?? error}`);
    wrapped.code = 'CODEX_HOOKS_INVALID';
    throw wrapped;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('Codex hooks.json must contain a JSON object');
  if (doc.hooks !== undefined && (doc.hooks === null || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks))) {
    throw new Error('Codex hooks.json hooks field must be an object');
  }
  if (doc.hooks === undefined) doc.hooks = {};
  return { doc, existed: true };
}

function isOurHandler(handler) {
  return handler?.type === 'command' && typeof handler.command === 'string'
    && handler.command.includes('codex-quota-handoff') && handler.command.includes(HOOK_BASENAME);
}

function eventGroups(doc) {
  const value = doc.hooks.PostModelRequest;
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    const error = new Error('Codex hooks.json hooks.PostModelRequest must be an array; refusing to overwrite it');
    error.code = 'CODEX_HOOKS_SHAPE';
    throw error;
  }
  for (const group of value) {
    if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.hooks)) {
      const error = new Error('Codex hooks.json PostModelRequest contains an unrecognized matcher group; refusing to edit it');
      error.code = 'CODEX_HOOKS_SHAPE';
      throw error;
    }
  }
  return value;
}

/** Remove only our command handlers; preserve every other handler and group metadata. */
function stripOwnHandlers(groups) {
  const kept = [];
  let removed = 0;
  for (const group of groups) {
    const remaining = group.hooks.filter((handler) => !isOurHandler(handler));
    removed += group.hooks.length - remaining.length;
    if (remaining.length === group.hooks.length) kept.push(group);
    else if (remaining.length > 0) kept.push({ ...group, hooks: remaining });
  }
  return { groups: kept, removed };
}

function backupFile(file) {
  const backup = `${file}.bak-quota-handoff-${Date.now()}-${randomUUID().slice(0, 8)}`;
  copyFileSync(file, backup, fsConstants.COPYFILE_EXCL);
  return backup;
}

function writeAtomically(file, body) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, body, { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

/**
 * Add our PostModelRequest handler. Existing hooks and unrelated JSON fields
 * are preserved. Idempotent: a second call replaces our previous handler.
 */
export function installCodexHook({ codexHome = codexHomeFromEnv(), dshHome = process.env.DSH_HOME || join(homedir(), '.dsh'), nodeExecutable = findNodeExecutable() } = {}) {
  const file = hooksJsonPath(codexHome);
  const { doc, existed } = readHookDoc(file);
  const script = installedHookScript(dshHome);
  mkdirSync(dirname(script), { recursive: true });
  for (const dir of [...Object.values(dirsFor(dshHome)).filter((v) => typeof v === 'string' && !v.endsWith('.ndjson'))]) mkdirSync(dir, { recursive: true });
  const tempScript = `${script}.${process.pid}.${randomUUID()}.tmp`;
  copyFileSync(SOURCE_HOOK, tempScript, fsConstants.COPYFILE_EXCL);
  renameSync(tempScript, script);

  const { groups } = stripOwnHandlers(eventGroups(doc));
  groups.push({ hooks: [commandHandler(nodeExecutable, dshHome)] });
  doc.hooks.PostModelRequest = groups;
  mkdirSync(dirname(file), { recursive: true });
  const body = `${JSON.stringify(doc, null, 2)}\n`;
  let backup = null;
  if (existed) backup = backupFile(file);
  writeAtomically(file, body);
  return { ok: true, hookFile: file, hookScript: script, backup, changed: true };
}

export function removeCodexHook({ codexHome = codexHomeFromEnv() } = {}) {
  const file = hooksJsonPath(codexHome);
  if (!existsSync(file)) return { ok: true, removed: false, hookFile: file };
  const { doc } = readHookDoc(file);
  const { groups: filtered, removed } = stripOwnHandlers(eventGroups(doc));
  if (removed === 0) return { ok: true, removed: false, hookFile: file };
  if (filtered.length === 0) delete doc.hooks.PostModelRequest;
  else doc.hooks.PostModelRequest = filtered;
  if (Object.keys(doc.hooks).length === 0 && Object.keys(doc).every((key) => key === 'hooks' || key === 'description')) {
    // keep a valid empty object; not deleting the file is safer for the user's other settings
  }
  const backup = backupFile(file);
  writeAtomically(file, `${JSON.stringify(doc, null, 2)}\n`);
  return { ok: true, removed: true, hookFile: file, backup };
}

export function codexHookStatus({ codexHome = codexHomeFromEnv(), dshHome = process.env.DSH_HOME || join(homedir(), '.dsh') } = {}) {
  const file = hooksJsonPath(codexHome);
  try {
    const { doc } = readHookDoc(file);
    const groups = Array.isArray(doc.hooks.PostModelRequest) ? doc.hooks.PostModelRequest : [];
    const installed = groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some(isOurHandler));
    return {
      installed,
      hookFile: file,
      hookScript: installedHookScript(dshHome),
      scriptExists: existsSync(installedHookScript(dshHome)),
      // Trust is owned by Codex (reviewed in its Hooks UI); this plugin cannot verify it from disk.
      trust: 'unverified-by-plugin',
      setupRequired: !installed,
    };
  } catch (error) {
    return {
      installed: false,
      hookFile: file,
      hookScript: installedHookScript(dshHome),
      setupRequired: true,
      error: String(error?.message ?? error),
    };
  }
}

export function manualCodexHookGuide(dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return [
    '自动配置未获授权，未修改 Codex Hook，也未启动自动模式。',
    '自动改写 Hook 默认禁用。要用 DSH 工具安装，用户必须在 DSH 配置界面显式设置 allowHookSetup: true，然后在对话中明确同意；模型自行传 userApproved 不算可信授权。',
    '要由你手动开启 Codex→DSH 额度监听：',
    `1. 将 ${SOURCE_HOOK} 复制到 ${installedHookScript(dshHome)}（或用插件提供的安装命令，在你明确确认后再执行）。`,
    `2. 在 ${hooksJsonPath()} 的 hooks.PostModelRequest 数组加入一个 command handler：`,
    JSON.stringify({ hooks: [commandHandler(findNodeExecutable(), dshHome)] }, null, 2),
    '   可在 Codex CLI 运行 /hooks，或在 Codex Desktop 设置→Hooks 中检查。',
    '3. 在 Codex 的 Hooks 审查中信任该 Hook。',
    '4. 保持 DSH 运行；只有 DSH 在这之后读取到额度失败事件，才可能生成交接文件并安排自动续跑。',
    '5. 若你拒绝电脑操作权限，当前对话的自动配置到此终止；以上步骤随时可由你手动完成。不要手动把当前带旧 cwd 的线程当作新项目线程。',
  ].join('\n');
}
