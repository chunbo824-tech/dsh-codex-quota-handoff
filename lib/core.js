/**
 * Pure policy for dsh-codex-quota-handoff.
 *
 * This module deliberately has no DSH, Codex, filesystem-write or network
 * calls. It classifies one already-finished Codex tool result and describes a
 * safe manual handoff. index.js owns the host integration.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const QUOTA_CODE = 'CODEX_QUOTA_EXCEEDED';
export const QUOTA_TOOLS = Object.freeze(['codex_ask', 'codex_poll']);
export const DEFAULTS = Object.freeze({
  enabled: true,
  handoffDir: '.codex-handoff',
  workspaceRoots: Object.freeze([]),
});

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function safePath(value, platform = process.platform) {
  const api = platform === 'win32' ? path.win32 : path.posix;
  const resolved = api.resolve(value);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when child is parent itself or a descendant (lexical, case-aware on Windows). */
export function pathInside(parent, child, platform = process.platform) {
  const api = platform === 'win32' ? path.win32 : path.posix;
  const base = safePath(parent, platform);
  const candidate = safePath(child, platform);
  const relative = api.relative(base, candidate);
  return relative === '' || (!relative.startsWith('..') && !api.isAbsolute(relative));
}

export function defaultDshHome(env = process.env) {
  return env.DSH_HOME ? path.resolve(env.DSH_HOME) : path.join(homedir(), '.dsh');
}

/** Validate the small, JSON-only configuration and fill stable defaults. */
export function resolveConfig(input = {}) {
  if (input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ConfigError('config must be an object');
  }
  const unknown = Object.keys(input).filter((key) => !['enabled', 'handoffDir', 'workspaceRoots'].includes(key));
  if (unknown.length) throw new ConfigError(`unknown config field: ${unknown.join(', ')}`);

  const enabled = input.enabled === undefined ? DEFAULTS.enabled : input.enabled;
  if (typeof enabled !== 'boolean') throw new ConfigError('enabled must be boolean');

  const rawDir = input.handoffDir === undefined ? DEFAULTS.handoffDir : input.handoffDir;
  if (typeof rawDir !== 'string' || !rawDir.trim() || rawDir.includes('\0')) {
    throw new ConfigError('handoffDir must be a non-empty relative path');
  }
  const portable = rawDir.trim().replaceAll('\\', '/');
  if (path.posix.isAbsolute(portable) || path.win32.isAbsolute(rawDir)) {
    throw new ConfigError('handoffDir must be relative to the DSH session workspace');
  }
  const handoffDir = path.posix.normalize(portable).replace(/\/$/, '');
  if (handoffDir === '.' || handoffDir === '..' || handoffDir.startsWith('../')) {
    throw new ConfigError('handoffDir must stay inside the DSH session workspace');
  }

  const rawRoots = input.workspaceRoots === undefined ? [] : input.workspaceRoots;
  if (!Array.isArray(rawRoots) || rawRoots.some((root) => typeof root !== 'string' || !path.isAbsolute(root))) {
    throw new ConfigError('workspaceRoots must be an array of absolute paths');
  }
  const workspaceRoots = [...new Set(rawRoots.map((root) => path.resolve(root)))];

  return Object.freeze({ enabled, handoffDir, workspaceRoots: Object.freeze(workspaceRoots) });
}

function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function shortId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null;
}

function isoReset(value) {
  if (typeof value !== 'string') return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function resetFromMessage(message) {
  if (typeof message !== 'string') return null;
  const found = message.match(/(?:reset(?:s)?\s+at|reset\s+time)\s*[:=]?\s*["']?(\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?)/i);
  return found ? isoReset(found[1]) : null;
}

/**
 * Return quota-handoff metadata only when a dsh-codex-advisor call ended
 * because of the Codex account quota. Ordinary prose containing "quota" is
 * never enough: the structured error code is required.
 */
export function detectQuotaFailure(exec, result) {
  if (!exec || !QUOTA_TOOLS.includes(exec.name)) return null;
  const value = asObject(result?.value);
  let found = false;
  if (value) {
    found = value.code === QUOTA_CODE
      || (value.status === 'failed' && asObject(value.last_failure)?.code === QUOTA_CODE);
  }
  if (!found && result?.isError) {
    const code = asObject(result.error)?.info?.code;
    const message = asObject(result.error)?.message;
    found = code === QUOTA_CODE || (typeof message === 'string' && message.includes(QUOTA_CODE));
  }
  if (!found && Array.isArray(result?.content) && (!value || value.status === 'failed')) {
    // Compatibility for an older advisor that rendered the structured code
    // only in its text block. This pattern is the advisor's exact line format.
    found = result.content.some((block) => block?.type === 'text'
      && /\bstatus:\s*failed\s*\(CODEX_QUOTA_EXCEEDED\)/.test(String(block.text ?? '')));
  }
  if (!found) return null;

  const quota = asObject(value?.quota);
  const failed = asObject(value?.last_failure);
  const resetAt = isoReset(quota?.resetAt)
    ?? isoReset(value?.resetAt)
    ?? isoReset(failed?.resetAt)
    ?? resetFromMessage(value?.message);
  return Object.freeze({
    code: QUOTA_CODE,
    tool: exec.name,
    resetAt,
    threadId: shortId(value?.thread_id),
    turnId: shortId(value?.turn_id),
  });
}

/**
 * Turn a DSH working-directory result into a confined handoff description.
 * A path inside DSH_HOME is never accepted as a project directory: that is a
 * configuration/profile location, not evidence of the user's project.
 */
export function classifyWorkspace({ root, handoffDir, dshHome, workspaceRoots = [] } = {}) {
  if (typeof root !== 'string' || !root.trim()) {
    return Object.freeze({ ok: false, code: 'WORKSPACE_UNRESOLVED', workspace: null });
  }
  let workspace;
  try {
    workspace = realpathSync.native(path.resolve(root));
  } catch {
    return Object.freeze({ ok: false, code: 'WORKSPACE_UNRESOLVED', workspace: null });
  }

  let home;
  try {
    home = realpathSync.native(path.resolve(dshHome));
  } catch {
    home = path.resolve(dshHome);
  }
  if (pathInside(home, workspace)) {
    return Object.freeze({ ok: false, code: 'DSH_HOME_WORKSPACE', workspace });
  }

  if (workspaceRoots.length > 0) {
    const allowed = workspaceRoots.some((candidate) => {
      try {
        return pathInside(realpathSync.native(path.resolve(candidate)), workspace);
      } catch {
        return false; // an unusable configured root allows nothing
      }
    });
    if (!allowed) {
      return Object.freeze({ ok: false, code: 'OUTSIDE_ALLOWED_WORKSPACES', workspace });
    }
  }

  const handoffPath = path.join(workspace, ...handoffDir.split('/'));
  if (!pathInside(workspace, handoffPath)) {
    return Object.freeze({ ok: false, code: 'HANDOFF_DIR_ESCAPES_WORKSPACE', workspace });
  }
  return Object.freeze({
    ok: true,
    code: 'OK',
    workspace,
    handoffDir: handoffPath,
    progressPath: path.join(handoffPath, 'PROGRESS.md'),
    continuePath: path.join(handoffPath, 'CONTINUE.md'),
  });
}

export function workspaceProblemText(code, workspace) {
  const where = workspace ? ` ${workspace}` : '';
  switch (code) {
    case 'DSH_HOME_WORKSPACE':
      return `The DSH-resolved workspace${where} is inside the DSH home/profile directory, not a project directory.`;
    case 'OUTSIDE_ALLOWED_WORKSPACES':
      return `The DSH-resolved workspace${where} is outside the configured workspaceRoots allowlist.`;
    case 'HANDOFF_DIR_ESCAPES_WORKSPACE':
      return 'The configured handoffDir resolves outside the project workspace.';
    default:
      return `No usable DSH session workspace was resolved${workspace ? ` (received ${workspace})` : ''}.`;
  }
}

/** The one extra block appended to the failed Codex tool result. */
export function buildReminder(hit, workspace) {
  const reset = hit.resetAt
    ? `Codex-reported reset time: ${hit.resetAt}.`
    : 'Codex did not report a reset time.';
  const ids = [
    hit.threadId ? `old thread: ${hit.threadId}` : null,
    hit.turnId ? `old turn: ${hit.turnId}` : null,
  ].filter(Boolean).join('; ');

  const head = [
    '[codex-quota-handoff] QUOTA EXHAUSTED — MANUAL HANDOFF REQUIRED',
    `The latest ${hit.tool} result reports CODEX_QUOTA_EXCEEDED. Do not retry it, do not start another Codex thread/model to work around the limit, and do not wait in a polling loop. ${reset}${ids ? ` (${ids})` : ''}`,
  ];

  if (!workspace.ok) {
    return [
      ...head,
      `WORKSPACE CHECK FAILED (${workspace.code}): ${workspaceProblemText(workspace.code, workspace.workspace)}`,
      'Do NOT write PROGRESS.md or CONTINUE.md in a DSH profile, process.cwd(), or any guessed directory. Do not send Codex a task. Tell the user the workspace binding must be fixed first: set/confirm the real project directory for this DSH session, add that exact directory to the codex-advisor allowedCwdRoots if needed, and use a fresh Codex thread with an explicit cwd. Report the quota exhaustion and reset time, then wait for the user.',
    ].join('\n');
  }

  return [
    ...head,
    `Workspace check: OK — ${workspace.workspace} (resolved from this DSH session, not process.cwd()).`,
    'Do this now with your ordinary file tools; do not call Codex to do it:',
    `1. Write or update ${workspace.progressPath} (short: at most about 1,200 words). Record the goal and constraints; what is actually complete with evidence; changed files; tests/commands and their results; open blockers or unknowns; the exact next step. Do not invent progress.`,
    `2. Write or update ${workspace.continuePath} (at most about 600 words) as a self-contained continuation instruction for a new Codex window. Start with the absolute workspace path and say to work only there; include the goal, constraints, current state, pointers to PROGRESS.md and key files, what to verify first, and what remains unauthorized. Include no secrets.`,
    '3. Tell the user both file paths. Say that nothing was sent automatically: the user must open a new Codex window and pass CONTINUE.md. Then stop the Codex task and wait; never call codex_ask/codex_poll to deliver the continuation.',
    'For the next Codex window, pass the absolute workspace path as an explicit cwd. If the advisor rejects it with CODEX_CWD_NOT_ALLOWED, ask the user to allow that exact directory in allowedCwdRoots. Never fall back to the DSH profile directory; if an old thread is bound to a different cwd, start a new thread instead of reusing it.',
  ].join('\n');
}

export function statusReport({ config, state, workspace }) {
  return {
    source: { plugin: 'dsh-codex-quota-handoff', version: '1.0.1' },
    enabled: config.enabled,
    handoffDir: config.handoffDir,
    workspaceRoots: [...config.workspaceRoots],
    workspace: workspace.ok ? {
      ok: true,
      path: workspace.workspace,
      handoffDir: workspace.handoffDir,
      progressPath: workspace.progressPath,
      continuePath: workspace.continuePath,
    } : {
      ok: false,
      code: workspace.code,
      observedPath: workspace.workspace,
      message: workspaceProblemText(workspace.code, workspace.workspace),
    },
    lastIncident: state.lastIncident,
    lastInternalError: state.lastError ? String(state.lastError).slice(0, 300) : null,
    automaticSend: false,
  };
}
