/**
 * dsh-codex-quota-handoff — a passive DSH Host listener.
 *
 * It observes completed tool calls in real time. When dsh-codex-advisor reports
 * CODEX_QUOTA_EXCEEDED (directly, or in a correlated late-idle poll), it
 * appends a DART recovery reminder to that same tool result.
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
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { buildHandoffTemplate, validateHandoffBundle } from './vendor/dsh-codex-advisor/lib/handoff-contract.mjs';
import { readDartRecovery, resolveDartRecovery } from './lib/dart-recovery.mjs';

export const name = 'codex-quota-handoff';
export const inject = ['tools', 'connection', 'connection.authentication'];

function applyQuota(ctx, config, { getAdvisor, readRecovery }) {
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

  async function inspectWorkspace(exec, session, { checkHandoffPaths = false } = {}) {
    const directories = get('workingDirectory');
    const options = { handoffDir: config.handoffDir, dshHome, workspaceRoots: config.workspaceRoots, checkHandoffPaths };
    if (!directories || typeof directories.ensure !== 'function' || !exec?.agent) {
      return classifyWorkspace(options);
    }
    let root;
    try {
      root = await directories.ensure(exec.agent, exec.signal);
    } catch (error) {
      session.lastError = `workingDirectory.ensure: ${error?.message ?? String(error)}`;
      return classifyWorkspace(options);
    }
    return classifyWorkspace({ ...options, root });
  }

  function expectedFromState(state) {
    const last = state.lastIncident;
    if (!last || typeof last.incidentId !== 'string') return null;
    return Object.freeze({
      incidentId: last.incidentId,
      failedAt: last.failedAt ?? last.at,
      resetAt: last.resetAt ?? null,
    });
  }

  function incidentError(state, workspace) {
    if (!workspace.ok) return 'E_WORKSPACE';
    if (!state.lastIncident) return 'E_NO_INCIDENT';
    if (state.lastIncident.workspace !== workspace.workspace) return 'E_WORKSPACE_CHANGED';
    return null;
  }

  async function validateForExec(exec) {
    const state = stateFor(exec);
    const workspace = await inspectWorkspace(exec, state);
    const error = incidentError(state, workspace);
    if (error) return { workspace, validation: { ok: false, primary_code: error, errors: [] } };
    const expected = expectedFromState(state);
    if (!expected) return { workspace, validation: { ok: false, primary_code: 'E_NO_INCIDENT', errors: [] } };
    return {
      workspace,
      expected,
      validation: validateHandoffBundle(workspace.workspace, { handoffDir: config.handoffDir, expected }),
    };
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

      let workspace = await inspectWorkspace(exec, session);
      const advisor = getAdvisor();
      const autoState = advisor?.autoStateFor?.(exec?.agent?.id) ?? null;
      if (workspace.ok && autoState?.workspace && autoState.workspace !== workspace.workspace) {
        workspace = { ok: false, code: 'E_WORKSPACE_CHANGED', workspace: workspace.workspace };
      }
      const incidentId = autoState?.incident_id ?? `manual-${randomUUID()}`;
      const reminder = buildReminder({ ...hit, incidentId }, workspace, config);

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
      const at = new Date().toISOString();
      session.lastIncident = {
        at,
        incidentId,
        failedAt: autoState?.failed_at ?? at,
        tool: hit.tool,
        code: hit.code,
        resetAt: autoState?.reset_at ?? hit.resetAt,
        threadId: hit.threadId,
        turnId: hit.turnId,
        workspaceOk: workspace.ok,
        workspaceCode: workspace.code,
        workspace: workspace.ok ? workspace.workspace : null,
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
          const writer = await dispatchExternalQuotaEvent(event, {
            ctx, config, dshHome,
            onWriterReady: (writer) => {
              // Bind before queueing: the DSH agent may call the template tool
              // before sessionController.prompt() resolves.
              const writerState = stateFor({ agent: { id: writer.sessionId } });
              writerState.lastIncident = {
                at: new Date().toISOString(),
                incidentId: event.id,
                failedAt: event.observed_at,
                resetAt: event.reset_at ?? null,
                threadId: event.thread_id ?? null,
                turnId: event.turn_id ?? null,
                tool: 'codex_hook',
                code: QUOTA_CODE,
                workspaceOk: true,
                workspaceCode: 'OK',
                workspace: writer.workspace,
              };
            },
            onWriterFailed: (writer) => {
              const writerState = stateFor({ agent: { id: writer.sessionId } });
              if (writerState.lastIncident?.incidentId === event.id) writerState.lastIncident = null;
              writerState.lastError = 'external handoff writer prompt was not accepted';
            },
          });
          const at = new Date().toISOString();
          externalState.handled += 1;
          externalState.lastEventAt = at;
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
              incidentId: event.id,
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
        const workspace = await inspectWorkspace(exec, state);
        const report = statusReport({ config, state, workspace });
        const expected = expectedFromState(state);
        report.recovery = { enhancedEvaluation: config.enhancedEvaluation, tool: 'quota_handoff_resume' };
        report.handoffContract = {
          version: '1.0.0',
          validation: config.enhancedEvaluation && expected && !incidentError(state, workspace)
            ? validateHandoffBundle(workspace.workspace, { handoffDir: config.handoffDir, expected })
            : null,
        };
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

    const resumeTool = {
      name: 'quota_handoff_resume',
      description: 'Read the verified DART recovery package for the current quota incident and workspace. Use context as new-window background. This does not dispatch, accept work, or change SQLite.',
      parameters: { type: 'object', properties: { incident_id: { type: 'string' } } },
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: value.ok ? value.package.context : JSON.stringify(value) }] },
      execute: async (args, exec) => {
        const state = stateFor(exec);
        const workspace = await inspectWorkspace(exec, state);
        const incident = state.lastIncident;
        const error = incidentError(state, workspace);
        if (error) return { ok: false, primary_code: error };
        if (args?.incident_id !== undefined && args.incident_id !== incident.incidentId) {
          return { ok: false, primary_code: 'E_INCIDENT_MISMATCH' };
        }
        const recovery = await readRecovery(workspace.workspace);
        const currentWorkspace = await inspectWorkspace(exec, state);
        if (currentWorkspace.workspace !== workspace.workspace || !currentWorkspace.ok) {
          return { ok: false, primary_code: 'E_WORKSPACE_CHANGED' };
        }
        if (state.lastIncident !== incident) return { ok: false, primary_code: 'E_INCIDENT_MISMATCH' };
        return { ...recovery, incident_id: incident.incidentId, workspace: workspace.workspace };
      },
    };
    const offResume = tools.register(resumeTool);
    if (typeof offResume === 'function') disposers.push(offResume);

    if (config.enhancedEvaluation) {
      const templateTool = {
        name: 'quota_handoff_template',
        description: 'Read-only template generator for the qualified new-window handoff contract v1.0.0. Call after a detected quota failure; fill all @@填写:...@@ placeholders with real project state, write PROGRESS.md + CONTINUE.md + MANIFEST.json, then call quota_handoff_validate. It never writes files or schedules anything.',
        parameters: {
          type: 'object',
          properties: { incident_id: { type: 'string', description: 'Optional expected incident id; must match the current session incident.' } },
        },
        timeoutMs: 30000,
        isConcurrencySafe: () => true,
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
        execute: async (args, exec) => {
          const state = stateFor(exec);
          if (args?.incident_id && args.incident_id !== state.lastIncident?.incidentId) {
            return { ok: false, primary_code: 'E_INCIDENT_MISMATCH', message: 'incident_id is not the current incident for this DSH session.' };
          }
          if (!state.lastIncident?.incidentId) {
            return { ok: false, primary_code: 'E_NO_INCIDENT', message: 'No quota failure is recorded for this session. A template cannot invent the incident binding.' };
          }
          const workspace = await inspectWorkspace(exec, state, { checkHandoffPaths: true });
          const error = incidentError(state, workspace);
          if (error) return { ok: false, primary_code: error, workspace };
          const template = buildHandoffTemplate({
            workspace: workspace.workspace,
            incidentId: state.lastIncident.incidentId,
            failedAt: state.lastIncident.failedAt ?? state.lastIncident.at,
            resetAt: state.lastIncident.resetAt ?? null,
            generatedAt: new Date().toISOString(),
          });
          return {
            ok: true,
            contract: { schema: template.schema, version: template.version, doc: 'docs/HANDOFF-CONTRACT.md' },
            paths: {
              workspace: workspace.workspace,
              progress: join(workspace.handoffDir, 'PROGRESS.md'),
              continue: join(workspace.handoffDir, 'CONTINUE.md'),
              manifest: join(workspace.handoffDir, 'MANIFEST.json'),
            },
            template,
            instructions: 'Replace every @@填写:...@@ placeholder from current records, never invent evidence. The next_step.text must occur verbatim in both Markdown files. After final edits compute files.* bytes/sha256 for MANIFEST.json. Then call quota_handoff_validate. A missing or invalid file means NO qualified handoff.',
          };
        },
      };
      const offTemplate = tools.register(templateTool);
      if (typeof offTemplate === 'function') disposers.push(offTemplate);

      const validateTool = {
        name: 'quota_handoff_validate',
        description: 'Read and deterministically validate the three-file new-window handoff contract (PROGRESS.md, CONTINUE.md, MANIFEST.json) for this session current quota incident. Returns all E_ errors and fixes; read-only. It never writes files, arms a timer or starts Codex.',
        parameters: { type: 'object', properties: {} },
        timeoutMs: 30000,
        isConcurrencySafe: () => true,
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
        execute: async (_args, exec) => {
          const { validation, workspace, expected } = await validateForExec(exec);
          return {
            ok: validation.ok,
            contract: 'dsh.codex.quota-handoff@1.0.0',
            incident_id: expected?.incidentId ?? null,
            workspace: workspace.ok ? workspace.workspace : null,
            validation,
            guidance: validation.ok ? 'Supplemental evaluation documents validated. Get the mechanical background through quota_handoff_resume.' : 'Correct the supplemental documents and rerun quota_handoff_validate.',
          };
        },
      };
      const offValidate = tools.register(validateTool);
      if (typeof offValidate === 'function') disposers.push(offValidate);
    }

    const setupTool = {
      name: 'quota_handoff_setup',
      description: [
        'Configure (or inspect/remove) the Codex→DSH quota-handoff Hook.',
        'Mutating actions are disabled unless the USER has set the non-default config allowHookSetup=true in the DSH UI.',
        'Before an authorized install, ASK THE USER ONCE for permission and pass userApproved:true. This argument is not proof of consent by itself.',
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
            if (config.allowHookSetup !== true) {
              return {
                ok: false, consentRequired: true, stopConversation: true,
                message: 'Hook removal is disabled by default. The user must explicitly enable allowHookSetup in the DSH configuration UI or remove the handler manually.',
                manualGuide: manualCodexHookGuide(dshHome),
              };
            }
            if (args?.userApproved !== true) {
              return { ok: false, consentRequired: true, stopConversation: true, message: 'Ask the user before removing the hook.', manualGuide: manualCodexHookGuide(dshHome) };
            }
            return { ok: true, removed: removeCodexHook(), note: 'Codex may still list/trust the now-removed hook until its next scan.' };
          }
          if (action === 'install') {
            if (config.allowHookSetup !== true || args?.userApproved !== true) {
              return {
                ok: false,
                consentRequired: true,
                stopConversation: true,
                message: 'No trusted user authorization for hook-file mutation. The model-supplied userApproved flag alone is not enough; the user must set allowHookSetup=true in the DSH configuration UI and explicitly ask for installation. Otherwise stop and present manualGuide.',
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
  let dartRecovery;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    advisor = source.advisor ?? {};
    dartRecovery = source.dartRecovery;
    delete source.advisor;
    delete source.dartRecovery;
  }
  if (source?.enabled === false) return undefined;
  const config = resolveConfig(source);
  const dart = resolveDartRecovery(dartRecovery);
  const readRecovery = async (root) => {
    const workspace = classifyWorkspace({ root, handoffDir: config.handoffDir, dshHome: defaultDshHome(), workspaceRoots: config.workspaceRoots, checkHandoffPaths: false });
    if (!workspace.ok) return { ok: false, primary_code: workspace.code, errors: [] };
    return readDartRecovery(dart, workspace.workspace);
  };
  const disposeQuota = applyQuota(ctx, config, { getAdvisor: () => managerForContext(ctx), readRecovery });
  if (advisor === false) return disposeQuota;
  if (advisor && typeof advisor === 'object' && !Array.isArray(advisor) && advisor.autoHandoffDir === undefined
    && source && typeof source === 'object' && typeof source.handoffDir === 'string') {
    advisor = { ...advisor, autoHandoffDir: source.handoffDir };
  }
  applyAdvisor(ctx, advisor, { readRecovery });
  return disposeQuota;
}

export { QUOTA_CODE };
