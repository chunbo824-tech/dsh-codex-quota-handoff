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
import { apply as applyAdvisor, managerForContext } from './vendor/dsh-codex-advisor/index.js';
import { ExternalCodexBridge, listPendingEvents } from './lib/external-bridge.mjs';
import { dispatchExternalQuotaEvent } from './lib/external-dispatch.mjs';
import {
  codexHookStatus,
  findNodeExecutable,
  installCodexHook,
  manualCodexHookGuide,
  removeCodexHook,
} from './lib/codex-hook-install.mjs';

export const name = 'codex-quota-handoff';
export const inject = ['tools'];

function applyQuota(ctx, rawConfig = {}, { getAdvisor = () => null } = {}) {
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
  const externalState = {
    enabled: config.externalBridge,
    bridge: 'file-spool',
    handled: 0,
    lastEventAt: null,
    lastEventId: null,
    lastWriterSessionId: null,
    lastWriterWorkspace: null,
    lastError: null,
  };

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

  if (config.externalBridge) {
    let externalBridge = null;
    externalBridge = new ExternalCodexBridge({
      dshHome,
      onEvent: async (event) => {
        try {
          const writer = await dispatchExternalQuotaEvent(event, { ctx, config, dshHome });
          externalState.handled += 1;
          externalState.lastEventAt = new Date().toISOString();
          externalState.lastEventId = event.id;
          externalState.lastWriterSessionId = writer.sessionId;
          externalState.lastWriterWorkspace = writer.workspace;
          externalState.lastError = null;
          const advisor = getAdvisor();
          if (advisor && typeof advisor.noteExternalQuotaFailure === 'function') {
            advisor.noteExternalQuotaFailure({
              workspace: writer.workspace,
              failedAt: event.observed_at,
              resetAt: event.reset_at ?? null,
              threadId: event.thread_id ?? null,
            });
          }
        } catch (error) {
          externalState.lastError = String(error?.message ?? error).slice(0, 500);
          throw error;
        }
      },
      log: (level, data) => {
        if (level === 'warn' && data?.message) externalState.lastError = String(data.message).slice(0, 500);
      },
    });
    externalBridge.start();
    disposers.push(() => externalBridge?.stop());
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
        const report = statusReport({ config, state, workspace: await inspectWorkspace(exec, state) });
        report.externalCodex = {
          ...externalState,
          pendingEvents: config.externalBridge ? listPendingEvents(dshHome).length : 0,
        };
        report.externalCodex.hook = codexHookStatus({ codexHome: undefined, dshHome });
        return report;
      },
    };
    const offTool = tools.register(statusTool);
    if (typeof offTool === 'function') disposers.push(offTool);

    const setupTool = {
      name: 'quota_handoff_setup',
      description: [
        'Configure (or inspect/remove) the Codex→DSH quota-handoff Hook.',
        'On the first deployment, ASK THE USER ONCE for permission before calling action=install with userApproved:true.',
        'Explain that this may modify $CODEX_HOME/hooks.json, copy a local hook script, and — if computer-use permission is granted — let DSH review/trust the new hook in Codex.',
        'If the user declines, do not install: stop this onboarding, do not start automatic mode, and present the returned manualGuide for manual setup.',
        'After install, Codex still requires its own Hooks review/trust; verify that separately.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'install', 'remove'], description: 'Inspect, install, or remove the Codex hook.' },
          userApproved: { type: 'boolean', description: 'Set true only after the user explicitly approved the one-time computer-operation/config setup.' },
        },
        required: ['action'],
      },
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      execute: async (args) => {
        const action = args?.action ?? 'status';
        try {
          if (action === 'status') {
            return { ok: true, codexHook: codexHookStatus({ dshHome }), guide: codexHookStatus({ dshHome }).installed ? undefined : manualCodexHookGuide(dshHome) };
          }
          if (action === 'remove') {
            return { ok: true, removed: removeCodexHook(), note: 'Codex may still list/trust the now-removed hook until its next scan.' };
          }
          if (action === 'install') {
            if (args?.userApproved !== true) {
              return {
                ok: false,
                consentRequired: true,
                stopConversation: true,
                message: 'Ask the user once for permission to modify Codex hooks and use computer operation to finish its Hook trust. Do not install unless they say yes. If they decline, stop this onboarding and present manualGuide.',
                manualGuide: manualCodexHookGuide(dshHome),
              };
            }
            const result = installCodexHook({ dshHome, nodeExecutable: findNodeExecutable() });
            return {
              ok: true,
              ...result,
              codexHook: codexHookStatus({ dshHome }),
              nextStep: 'Codex requires user review/trust of the changed hook (Settings → Hooks or /hooks). Within the user\'s one-time computer-use permission, DSH may operate the Codex UI to trust it; otherwise tell the user to do that step. Do not start automatic mode before the hook is usable.',
            };
          }
          return { ok: false, error: `unknown action: ${String(action)}` };
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error), manualGuide: action === 'install' ? manualCodexHookGuide(dshHome) : undefined };
        }
      },
    };
    const offSetup = tools.register(setupTool);
    if (typeof offSetup === 'function') disposers.push(offSetup);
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
  const disposeQuota = applyQuota(ctx, source, { getAdvisor: () => managerForContext(ctx) });
  if (source && typeof source === 'object' && source.enabled === false) return disposeQuota;
  if (advisor === false) return disposeQuota;
  if (advisor && typeof advisor === 'object' && !Array.isArray(advisor) && advisor.autoHandoffDir === undefined
    && source && typeof source === 'object' && typeof source.handoffDir === 'string') {
    advisor = { ...advisor, autoHandoffDir: source.handoffDir };
  }
  applyAdvisor(ctx, advisor);
  return disposeQuota;
}

export { QUOTA_CODE };
