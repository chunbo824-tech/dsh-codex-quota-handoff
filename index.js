/**
 * dsh-codex-quota-handoff — a passive DSH Host listener.
 *
 * It observes completed tool calls in real time. When dsh-codex-advisor reports
 * CODEX_QUOTA_EXCEEDED, it appends a manual-handoff reminder to that same tool
 * result. It never starts a model, calls Codex, talks to the network, or sends
 * the continuation instruction. The user remains the courier.
 */
import {
  buildReminder,
  classifyWorkspace,
  defaultDshHome,
  detectQuotaFailure,
  QUOTA_CODE,
  resolveConfig,
  statusReport,
} from './lib/core.js';

export const name = 'codex-quota-handoff';
export const inject = ['tools'];

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig);
  if (!config.enabled) return undefined;

  const state = { lastIncident: null, lastError: null };
  const get = (service) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(service) : ctx[service];
    } catch {
      return undefined;
    }
  };
  const dshHome = defaultDshHome(process.env);

  async function inspectWorkspace(exec) {
    const directories = get('workingDirectory');
    if (!directories || typeof directories.ensure !== 'function' || !exec?.agent) {
      return classifyWorkspace({ handoffDir: config.handoffDir, dshHome, workspaceRoots: config.workspaceRoots });
    }
    let root;
    try {
      root = await directories.ensure(exec.agent, exec.signal);
    } catch (error) {
      state.lastError = `workingDirectory.ensure: ${error?.message ?? String(error)}`;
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
    try {
      if (!decision || decision.kind !== 'accept') return decision;
      const hit = detectQuotaFailure(exec, result);
      if (!hit) return decision;

      const workspace = await inspectWorkspace(exec);
      state.lastIncident = {
        at: new Date().toISOString(),
        tool: hit.tool,
        code: hit.code,
        resetAt: hit.resetAt,
        threadId: hit.threadId,
        turnId: hit.turnId,
        workspaceOk: workspace.ok,
        workspaceCode: workspace.code,
      };

      // PostToolDecision cannot contain both value and content. A rare
      // third-party value rewrite therefore keeps its decision; we never
      // corrupt a tool result just to force a reminder into it.
      if (Object.prototype.hasOwnProperty.call(decision, 'value')) {
        state.lastError = 'another post-execute listener replaced the result value; reminder not appended';
        return decision;
      }
      const original = Array.isArray(decision.content) ? decision.content : result?.content;
      if (!Array.isArray(original)) return decision;
      return {
        ...decision,
        content: [...original, { type: 'text', text: buildReminder(hit, workspace) }],
      };
    } catch (error) {
      // Observation must never break the tool result or the DSH turn.
      state.lastError = `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`;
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
      description: 'Read-only diagnostic for dsh-codex-quota-handoff: whether the listener is enabled, the DSH-resolved workspace and safety status, the expected handoff paths, and the last detected quota failure. It does not contact Codex or write files.',
      parameters: { type: 'object', properties: {} },
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      execute: async (_args, exec) => statusReport({ config, state, workspace: await inspectWorkspace(exec) }),
    };
    const offTool = tools.register(statusTool);
    if (typeof offTool === 'function') disposers.push(offTool);
  }

  const dispose = () => {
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

export { QUOTA_CODE };
