/**
 * Turn a Codex-hook quota event into a DSH handoff-writing turn.
 *
 * This is deliberately separate from the DSH tool-result listener: a directly
 * opened Codex window has no DSH tool result to append to. DSH creates a fresh
 * ordinary session in the Codex session's real cwd, tells it to write the same
 * two handoff files, and leaves delivery to the user/manual flow (until the
 * file-gated automatic loop is armed).
 */
import { randomUUID } from 'node:crypto';
import { classifyWorkspace } from './core.js';

export function buildExternalHandoffPrompt(event, workspace) {
  const context = {
    source: 'Codex PostModelRequest hook',
    codex_session_id: event.session_id,
    codex_thread_id: event.thread_id,
    codex_turn_id: event.turn_id,
    model: event.model,
    cwd: workspace.workspace,
    observed_at: event.observed_at,
    reset_at: event.reset_at,
    transcript_path: event.transcript_path,
    error_summary: event.error,
    progress_path: workspace.progressPath,
    continue_path: workspace.continuePath,
  };
  return [
    '[Codex quota-handoff → DSH bridge]',
    'A user-started Codex window reported a quota failure through its Codex hook. The hook did not send the prompt or transcript; it only sent the structured metadata below.',
    '',
    JSON.stringify(context, null, 2),
    '',
    'Act now as DSH. This is the handoff-generation step, not the continuation-send step:',
    '1. Read the Codex transcript at transcript_path if it is readable, and use its actual recent content as evidence. If it is missing or unreadable, say so; do not invent task progress.',
    '2. Write or update the two files at progress_path and continue_path inside this workspace. PROGRESS.md: goal/constraints, verified work with evidence, changed files, commands/tests and results, blockers/unknowns, exact next step (about 1,200 words max). CONTINUE.md: a self-contained continuation instruction for a NEW Codex conversation in this same workspace, beginning with the absolute workspace path and “work only here” (about 600 words max). Include no secrets.',
    '3. Do not call codex_ask, codex_poll, codex_reset or any other Codex tool for this handoff. Do not send the continuation yourself. In manual mode, tell the user the two absolute paths and that they must decide what to pass to a new Codex window in this workspace.',
    '4. Do not modify unrelated project files. Do not retry the failed quota call. The workspace safety check has already accepted this cwd.',
  ].join('\n');
}

/**
 * @param {object} event validated Codex-hook envelope
 * @param {{ctx: object, config: {handoffDir: string, workspaceRoots: string[]}, dshHome: string}} options
 */
export async function dispatchExternalQuotaEvent(event, { ctx, config, dshHome }) {
  const workspace = classifyWorkspace({
    root: event.cwd,
    handoffDir: config.handoffDir,
    dshHome,
    workspaceRoots: config.workspaceRoots,
  });
  if (!workspace.ok) {
    const err = new Error(`external Codex event workspace is not safe: ${workspace.code}`);
    err.code = 'QUOTA_HANDOFF_BAD_WORKSPACE';
    err.workspace = workspace;
    throw err;
  }
  const controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController;
  if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
    const err = new Error('DSH sessionController is unavailable; cannot wake a handoff writer');
    err.code = 'QUOTA_HANDOFF_NO_SESSION_CONTROLLER';
    throw err;
  }
  const created = await controller.create({ cwd: workspace.workspace, sessionId: `session-${randomUUID()}` });
  const sessionId = created?.sessionId;
  if (!sessionId) throw new Error('DSH did not return a session id for the handoff writer');
  await controller.prompt({
    requestId: `quota-handoff-${randomUUID()}`,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: buildExternalHandoffPrompt(event, workspace) }],
  }, new AbortController().signal);
  return { sessionId, workspace: workspace.workspace, progressPath: workspace.progressPath, continuePath: workspace.continuePath };
}
