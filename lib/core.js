/**
 * Pure policy for dsh-codex-quota-handoff.
 *
 * This module deliberately has no DSH, Codex, filesystem-write or network
 * calls. It classifies one already-finished Codex tool result and describes a
 * safe manual handoff. index.js owns the host integration.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const VERSION = '1.6.1';
export const QUOTA_CODE = 'CODEX_QUOTA_EXCEEDED';
export const QUOTA_TOOLS = Object.freeze(['codex_ask', 'codex_poll']);
export const DEFAULTS = Object.freeze({
  enabled: true,
  handoffDir: '.codex-handoff',
  workspaceRoots: Object.freeze([]),
  // External wake-up creates DSH sessions from local spool files and may read
  // a transcript. It is a separate, explicit authorization, never a default.
  externalBridge: false,
  // Allows the model-callable setup tool to be mutating only after the user
  // has set this non-default boolean in the DSH configuration UI.
  allowHookSetup: false,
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

/**
 * True when the nearest existing path node is a real path inside workspace.
 * This follows directory junctions/symlinks for every existing component,
 * including a pre-created handoff directory or destination file. A dangling
 * symlink, an unreadable node, or an ancestor outside the workspace fails.
 *
 * The plugin does not write: this is a pre-flight check, not a replacement for
 * the eventual writer's own confinement and symlink protections.
 */
export function existingAncestorInside(workspace, target) {
  let current = path.resolve(target);
  for (;;) {
    try {
      return pathInside(workspace, realpathSync.native(current));
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return false;
      try {
        lstatSync(current);
        return false; // it exists but cannot be resolved (e.g. dangling link)
      } catch (statError) {
        if (statError?.code !== 'ENOENT') return false;
      }
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }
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
  const unknown = Object.keys(input).filter((key) => !['enabled', 'handoffDir', 'workspaceRoots', 'externalBridge', 'allowHookSetup', 'enhancedEvaluation'].includes(key));
  if (unknown.length) throw new ConfigError(`unknown config field: ${unknown.join(', ')}`);

  const enabled = input.enabled === undefined ? DEFAULTS.enabled : input.enabled;
  if (typeof enabled !== 'boolean') throw new ConfigError('enabled must be boolean');
  const externalBridge = input.externalBridge === undefined ? DEFAULTS.externalBridge : input.externalBridge;
  if (typeof externalBridge !== 'boolean') throw new ConfigError('externalBridge must be boolean');
  const allowHookSetup = input.allowHookSetup === undefined ? DEFAULTS.allowHookSetup : input.allowHookSetup;
  if (typeof allowHookSetup !== 'boolean') throw new ConfigError('allowHookSetup must be boolean');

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
  if (externalBridge && workspaceRoots.length === 0) {
    throw new ConfigError('externalBridge requires an explicit non-empty workspaceRoots allowlist');
  }

  const enhancedEvaluation = input.enhancedEvaluation ?? false;
  if (typeof enhancedEvaluation !== 'boolean') throw new ConfigError('enhancedEvaluation must be a boolean');
  return Object.freeze({ enabled, handoffDir, workspaceRoots: Object.freeze(workspaceRoots), externalBridge, allowHookSetup, enhancedEvaluation });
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

/** Stable in-memory correlation key for one running Codex turn. */
export function pendingTurnKey(threadId, turnId) {
  return `${threadId ?? ''}\u0000${turnId}`;
}

/** Capture a turn that a previous codex_ask/codex_poll result said was running. */
export function runningTurn(exec, result) {
  if (!exec || !QUOTA_TOOLS.includes(exec.name)) return null;
  const value = asObject(result?.value);
  if (value?.status !== 'running') return null;
  const turnId = shortId(value.turn_id);
  if (!turnId) return null;
  const threadId = shortId(value.thread_id);
  return Object.freeze({ key: pendingTurnKey(threadId, turnId), threadId, turnId });
}

/**
 * A late codex_poll can return status:"idle" after the failed turn was removed
 * from the active map. In that response only last_failure retains the quota
 * code. Accept it only when it is linked to a running turn this plugin
 * observed for the same DSH session. A re-polled, old failure has no pending
 * turn and is ignored.
 */
export function matchPendingQuota(exec, result, pending) {
  if (!exec || exec.name !== 'codex_poll') return null;
  const value = asObject(result?.value);
  const failure = asObject(value?.last_failure);
  if (value?.status !== 'idle' || failure?.code !== QUOTA_CODE) return null;
  const watches = pending instanceof Map ? [...pending.values()] : (Array.isArray(pending) ? pending : []);
  const args = asObject(exec.arguments) ?? {};
  const requestedTurn = shortId(args.turn_id);
  const requestedThread = shortId(args.thread_id);
  let candidates = watches.filter((watch) => watch && watch.turnId && typeof watch.key === 'string');
  if (requestedTurn) {
    candidates = candidates.filter((watch) => watch.turnId === requestedTurn);
    if (requestedThread) {
      candidates = candidates.filter((watch) => watch.threadId === requestedThread || watch.threadId === null);
    }
  } else {
    const visibleThread = requestedThread ?? shortId(value.thread_id);
    if (visibleThread) candidates = candidates.filter((watch) => watch.threadId === visibleThread);
    if (requestedThread) {
      candidates = candidates.filter((watch) => watch.threadId === requestedThread || watch.threadId === null);
    }
  }
  return candidates.length === 1 ? candidates[0] : null;
}

/** Drop a pending turn when its explicit terminal result (or idle poll) arrives. */
export function trackPendingTurns(exec, result, pending) {
  if (!exec || !QUOTA_TOOLS.includes(exec.name) || !(pending instanceof Map)) return;
  const value = asObject(result?.value);
  if (!value) return;
  if (value.status === 'running') {
    const watch = runningTurn(exec, result);
    if (watch) pending.set(watch.key, watch);
    return;
  }
  const args = asObject(exec.arguments) ?? {};
  const explicitTurn = shortId(args.turn_id);
  const explicitThread = shortId(args.thread_id);
  const visibleTurn = shortId(value.turn_id);
  for (const [key, watch] of pending) {
    if (explicitTurn && watch.turnId === explicitTurn
        && (!explicitThread || watch.threadId === explicitThread || watch.threadId === null)) {
      pending.delete(key);
    } else if (!explicitTurn && value.status !== 'idle' && visibleTurn && watch.turnId === visibleTurn) {
      pending.delete(key);
    }
  }
}

/**
 * Return quota-handoff metadata only when a dsh-codex-advisor call ended
 * because of the Codex account quota. Ordinary prose containing "quota" is
 * never enough: the structured error code is required. Pass pending to accept
 * a correlated late-idle poll; without it, only direct failures match.
 */
export function detectQuotaFailure(exec, result, { pending } = {}) {
  if (!exec || !QUOTA_TOOLS.includes(exec.name)) return null;
  const value = asObject(result?.value);
  const nested = asObject(value?.last_failure);
  let found = false;
  let correlated = null;
  if (value) {
    found = value.code === QUOTA_CODE
      || (value.status === 'failed' && nested?.code === QUOTA_CODE);
    if (!found && value.status === 'idle' && nested?.code === QUOTA_CODE) {
      correlated = matchPendingQuota(exec, result, pending);
      found = Boolean(correlated);
    }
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
  const resetAt = isoReset(quota?.resetAt)
    ?? isoReset(value?.resetAt)
    ?? isoReset(nested?.resetAt)
    ?? resetFromMessage(value?.message)
    ?? resetFromMessage(nested?.message);
  return Object.freeze({
    code: QUOTA_CODE,
    tool: exec.name,
    resetAt,
    threadId: shortId(value?.thread_id) ?? correlated?.threadId ?? null,
    turnId: correlated?.turnId ?? shortId(value?.turn_id),
  });
}

/**
 * Turn a DSH working-directory result into a confined handoff description.
 * A path inside DSH_HOME is never accepted as a project directory: that is a
 * configuration/profile location, not evidence of the user's project.
 * Existing symlinks/junctions on every candidate path are followed and must
 * remain inside the workspace.
 */
export function classifyWorkspace({ root, handoffDir, dshHome, workspaceRoots = [], checkHandoffPaths = true } = {}) {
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
  const progressPath = path.join(handoffPath, 'PROGRESS.md');
  const continuePath = path.join(handoffPath, 'CONTINUE.md');
  const manifestPath = path.join(handoffPath, 'MANIFEST.json');
  if (checkHandoffPaths && [handoffPath, progressPath, continuePath, manifestPath].some(
    (candidate) => !existingAncestorInside(workspace, candidate),
  )) {
    return Object.freeze({ ok: false, code: 'HANDOFF_PATH_UNSAFE', workspace });
  }
  return Object.freeze({
    ok: true,
    code: 'OK',
    workspace,
    handoffDir: handoffPath,
    progressPath,
    continuePath,
    manifestPath,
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
    case 'HANDOFF_PATH_UNSAFE':
      return 'The handoff directory or a destination file resolves outside the project workspace through a symlink or junction.';
    default:
      return `No usable DSH session workspace was resolved${workspace ? ` (received ${workspace})` : ''}.`;
  }
}

/** The one extra block appended to the failed Codex tool result. */
export function buildReminder(hit, workspace, { enhancedEvaluation = false } = {}) {
  const reset = hit.resetAt
    ? `Codex-reported reset time: ${hit.resetAt}.`
    : 'Codex did not report a reset time.';
  const incidentId = typeof hit.incidentId === 'string' ? hit.incidentId : null;
  const ids = [
    hit.threadId ? `old thread: ${hit.threadId}` : null,
    hit.turnId ? `old turn: ${hit.turnId}` : null,
  ].filter(Boolean).join('; ');

  const head = [
    '[codex-quota-handoff] QUOTA EXHAUSTED — MANUAL HANDOFF REQUIRED',
    `The latest ${hit.tool} result reports CODEX_QUOTA_EXCEEDED. Do not retry it, do not start another Codex thread/model to work around the limit, and do not wait in a polling loop. ${reset}${ids ? ` (${ids})` : ''}`,
    incidentId ? `Handoff incident: ${incidentId}.` : 'Handoff incident: unavailable; call quota_handoff_status to diagnose before claiming a valid handoff.',
  ];

  const workspaceRule = 'For the next Codex attempt, use a fresh thread bound to the true workspace. If your installed dsh-codex-advisor supports per-call cwd and allowedCwdRoots (the chunbo824-tech fork), pass the absolute workspace path as explicit cwd; if it answers CODEX_CWD_NOT_ALLOWED, ask the user to allow that exact directory. Public upstream v0.11.17 has no per-call cwd: instead fix the DSH session working directory (or the Advisor config cwd) and start a new thread. Never fall back to the DSH profile directory or reuse a thread bound to a different cwd.';

  if (!workspace.ok) {
    return [
      ...head,
      `WORKSPACE CHECK FAILED (${workspace.code}): ${workspaceProblemText(workspace.code, workspace.workspace)}`,
      'Do NOT write PROGRESS.md or CONTINUE.md in a DSH profile, process.cwd(), or any guessed directory. Do not send Codex a task. Tell the user the workspace binding must be fixed first: confirm the real project directory for this DSH session and start a fresh Codex thread there. Report the quota exhaustion and reset time, then wait for the user.',
      workspaceRule,
    ].join('\n');
  }

  const mechanical = [
    ...head,
    `Workspace check: OK — ${workspace.workspace} (resolved from this DSH session, not process.cwd()).`,
    'Call quota_handoff_resume to get the verified DART recovery package for this incident. Give its context to the user as the background for a new window in the same workspace. Keep this handoff read-only and do not invoke Codex tools. Domain actions must go through the existing DART runtime and its dispatch controls.',
  ];
  if (!enhancedEvaluation) return mechanical.join('\n');

  return [
    ...mechanical,
    `Supplementary evaluation files: ${workspace.progressPath}; ${workspace.continuePath}; ${workspace.manifestPath}.`,
    'Generate the supplemental documents from actual evidence. Their separate v1.0.0 validation covers the documentation bundle.',
    incidentId
      ? `1. Call quota_handoff_template with incident_id ${incidentId}. It returns the exact MANIFEST.json fields plus PROGRESS.md and CONTINUE.md templates and current incident values. Read docs/HANDOFF-CONTRACT.md if a field or error is unclear.`
      : '1. Call quota_handoff_template and check quota_handoff_status; a valid handoff needs a known incident ID.',
    'Only proceed with document writing when quota_handoff_template returns ok:true.',
    `2. Write all three files in ${workspace.handoffDir}: PROGRESS.md, CONTINUE.md, and the manifest MANIFEST.json. Put project name/goal/non-goals/constraints, current authoritative_inputs with their current SHA-256, phase, complete task status buckets, changes, tests, verified evidence, unverified items, blockers, and one exact next_step in the manifest. PROGRESS.md must use the seven template headings and contain the real current project state; CONTINUE.md must name this workspace, tell the new window to read PROGRESS.md, use the exact next_step text, and state what is unauthorized. Never claim a test passed without observed evidence; mark unknowns honestly. Do not leave template placeholders.`,
    '3. After the final edit, compute MANIFEST.json files.progress = {path:"PROGRESS.md", bytes:<UTF-8 byte count>, sha256:<hash of raw PROGRESS.md bytes>} and files.continue likewise for CONTINUE.md. Set generated_at to the actual UTC time; incident.failed_at, incident.reset_at and incident.id must exactly match the quota event/template.',
    '4. Call quota_handoff_validate for this incident and fix every E_ code it reports. Report whether the documentation validation passed.',
    '5. Report the validation result and the paths as supplemental notes. Use the DART recovery package for new-window background.',
  ].join('\n');
}

export function statusReport({ config, state, workspace }) {
  return {
    source: { plugin: 'dsh-codex-quota-handoff', version: VERSION },
    enabled: config.enabled,
    handoffDir: config.handoffDir,
    workspaceRoots: [...config.workspaceRoots],
    workspace: workspace.ok ? {
      ok: true,
      path: workspace.workspace,
      handoffDir: workspace.handoffDir,
      progressPath: workspace.progressPath,
      continuePath: workspace.continuePath,
      manifestPath: workspace.manifestPath,
    } : {
      ok: false,
      code: workspace.code,
      observedPath: workspace.workspace,
      message: workspaceProblemText(workspace.code, workspace.workspace),
    },
    lastIncident: state.lastIncident,
    lastInternalError: state.lastError ? String(state.lastError).slice(0, 300) : null,
    pendingTurnIds: state.pending ? [...state.pending.values()].map((turn) => turn.turnId) : [],
    automaticSend: false,
  };
}
