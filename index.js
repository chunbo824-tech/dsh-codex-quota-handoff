/**
 * dsh-codex-quota-handoff — a passive DSH Host listener.
 *
 * It observes completed tool calls in real time. When dsh-codex-advisor reports
 * CODEX_QUOTA_EXCEEDED (directly, or in a correlated late-idle poll), it
 * appends a manual-handoff reminder to that same tool result. It never starts
 * a model, calls Codex, talks to the network, or sends the continuation
 * instruction. The user remains the courier.
 */
import {
  buildReminder,
  classifyWorkspace,
  defaultDshHome,
  detectQuotaFailure,
  QUOTA_CODE,
  resolveConfig,
  statusReport,
  trackPendingTurns,
} from './lib/core.js';
import { apply as applyAdvisor } from './vendor/dsh-codex-advisor/index.js';

export const name = 'codex-quota-handoff';
export const inject = ['tools'];

function applyQuota(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig);
  if (!config.enabled) return undefined;

  // Diagnostics and running-turn correlation are local to one DSH session.
  // They are never shared across agents and never written to disk.
  const sessions = new Map();
  const stateFor = (exec) => {
    const key = exec?.agent?.id ?? '<no-agent>';
    let state = sessions.get(key);
    if (!state) {
      state = { lastIncident: null, lastError: null, pending: new Map() };
      sessions.set(key, state);
    }
    return state;
  };
  const get = (service) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(service) : ctx[service];
    } catch {
      return undefined;
    }
  };
  const dshHome = defaultDshHome(process.env);

  async function inspectWorkspace(exec, session) {
    const directories = get('workingDirectory');
    if (!directories || typeof directories.ensure !== 'function' || !exec?.agent) {
      return classifyWorkspace({ handoffDir: config.handoffDir, dshHome, workspaceRoots: config.workspaceRoots });
    }
    let root;
    try {
      root = await directories.ensure(exec.agent, exec.signal);
    } catch (error) {
      session.lastError = `workingDirectory.ensure: ${error?.message ?? String(error)}`;
      return classifyWorkspace({ handoffDir: config.handoffDir, dshHome, workspaceRoots: config.workspaceRoots });
    }
    return classifyWorkspace({
      root,
      handoffDir: config.handoffDir,
      dshHome,
      workspaceRoots: config.workspaceRoots,
    });
  }

  async function afterTool(exec, result, next) {
    const decision = await next();
    let session;
    try {
      if (!decision || decision.kind !== 'accept') return decision;
      if (!exec || !['codex_ask', 'codex_poll'].includes(exec.name)) return decision;
      session = stateFor(exec);

      const hit = detectQuotaFailure(exec, result, { pending: session.pending });
      if (!hit) {
        trackPendingTurns(exec, result, session.pending);
        return decision;
      }

      const workspace = await inspectWorkspace(exec, session);
      const reminder = buildReminder(hit, workspace);

      // PostToolDecision cannot contain both value and content. A rare
      // third-party value rewrite therefore keeps its decision; we never
      // corrupt a tool result just to force a reminder into it.
      if (Object.prototype.hasOwnProperty.call(decision, 'value')) {
        session.lastError = 'another post-execute listener replaced the result value; reminder not appended';
        session.pending.clear();
        return decision;
      }
      const original = Array.isArray(decision.content) ? decision.content : result?.content;
      if (!Array.isArray(original)) {
        session.lastError = 'tool result has no text content array; reminder not appended';
        session.pending.clear();
        return decision;
      }
      const updated = {
        ...decision,
        content: [...original, { type: 'text', text: reminder }],
      };

      // Update diagnostic state only after the reminder really is part of the
      // returned decision. This state proves recognition for THIS session,
      // not that DSH wrote either handoff file.
      session.pending.clear();
      trackPendingTurns(exec, result, session.pending);
      if (workspace.ok) session.lastError = null;
      session.lastIncident = {
        at: new Date().toISOString(),
        tool: hit.tool,
        code: hit.code,
        resetAt: hit.resetAt,
        threadId: hit.threadId,
        turnId: hit.turnId,
        workspaceOk: workspace.ok,
        workspaceCode: workspace.code,
      };
      return updated;
    } catch (error) {
      // Observation must never break the tool result or the DSH turn.
      if (session) session.lastError = `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`;
      return decision;
    }
  }

  const disposers = [];
  let offPost = null;
  if (typeof ctx.on === 'function') {
    offPost = ctx.on('tools/post-execute', afterTool);
    if (typeof offPost === 'function') disposers.push(offPost);
  }

  const tools = get('tools');
  if (tools && typeof tools.register === 'function') {
    const statusTool = {
      name: 'quota_handoff_status',
      description: 'Read-only diagnostic for dsh-codex-quota-handoff: whether the listener is enabled, the DSH-resolved workspace and safety status, the expected handoff paths, and the last detected quota failure for this DSH session. It does not contact Codex or write files.',
      parameters: { type: 'object', properties: {} },
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      execute: async (_args, exec) => {
        const state = stateFor(exec);
        return statusReport({ config, state, workspace: await inspectWorkspace(exec, state) });
      },
    };
    const offTool = tools.register(statusTool);
    if (typeof offTool === 'function') disposers.push(offTool);
  }

  const dispose = () => {
    sessions.clear();
    for (const off of disposers.splice(0).reverse()) {
      try {
        off?.();
      } catch {
        // A partially disposed host must not fail profile reload.
      }
    }
  };
  if (typeof ctx.on === 'function') ctx.on('dispose', dispose);
  return dispose;
}

/**
 * All-in-one bundle entry: the quota listener runs when the bundle is enabled;
 * the bundled Codex Advisor fork is enabled unless `advisor: false` is set.
 * Set `advisor: { ... }` for its normal options (allowedCwdRoots, model, ...).
 */
export function apply(ctx, rawConfig = {}) {
  const source = rawConfig && typeof rawConfig === 'object' ? { ...rawConfig } : rawConfig;
  let advisor = {};
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    advisor = source.advisor ?? {};
    delete source.advisor;
  }
  const disposeQuota = applyQuota(ctx, source);
  if (source && typeof source === 'object' && source.enabled === false) return disposeQuota;
  if (advisor === false) return disposeQuota;
  applyAdvisor(ctx, advisor);
  return disposeQuota;
}

export { QUOTA_CODE };
