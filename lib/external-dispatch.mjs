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

export function buildExternalHandoffPrompt(event, workspace, { enhancedEvaluation = false } = {}) {
  const opening = [
    '[Codex quota-handoff → DSH bridge]',
    `Codex reported quota exhaustion in ${JSON.stringify(workspace.workspace)}.`,
    `Call quota_handoff_resume for incident_id ${event.id}. Present the verified DART context for a new window in the same workspace, or report the error.`,
    'Keep this handoff read-only. Domain actions must go through the DART runtime. Do not call Codex tools or retry the failed turn.',
  ];
  if (!enhancedEvaluation) return opening.join('\n');

  const context = {
    source: 'Codex PostModelRequest hook',
    incident_id: event.id,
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
    manifest_path: workspace.manifestPath ?? workspace.progressPath.replace(/PROGRESS\.md$/, 'MANIFEST.json'),
  };
  return [
    ...opening,
    'Enhanced evaluation is enabled. The Hook supplied the following metadata for supplemental documentation.',
    '',
    JSON.stringify(context, null, 2),
    '',
    'Generate the supplementary documents in this DSH session:',
    '1. Read the Codex transcript at transcript_path if it is readable, and use its actual recent content as evidence. If it is missing or unreadable, say so; do not invent task progress.',
    `2. Call quota_handoff_template for incident_id ${event.id}. It returns the required contract v1.0.0 templates and current incident binding. A handoff is qualified only when PROGRESS.md, CONTINUE.md and MANIFEST.json all exist and quota_handoff_validate returns ok:true; mere existence is not enough.`,
    'Only proceed with document writing when quota_handoff_template returns ok:true.',
    '3. Write all three files inside this workspace from actual project state (not merely this plugin test). Fill every placeholder. PROGRESS.md must use the seven contract headings and include project goal/constraints, current authoritative inputs, phase, complete task status buckets, verified evidence, changed files, tests/unverified, blockers and one exact next step. CONTINUE.md must begin with the absolute workspace path and "Work only here", point at PROGRESS.md, include the exact next_step text, and state constraints/unauthorized actions. MANIFEST.json must include current input SHA-256 values, generated_at, and final byte counts + SHA-256 of both Markdown files. Do not invent evidence; use UNKNOWN and unverified entries honestly.',
    '4. After the final edit call quota_handoff_validate. Fix every E_ error and validate again. Then report both absolute Markdown paths, the manifest path, and the actual validation result. If validation failed, say it is NOT qualified.',
    '5. Give the user the DART recovery package for the new window. The supplemental documentation does not authorize any domain action.',
    '6. Do not modify unrelated project files. Do not retry the failed quota call. The workspace safety check has already accepted this cwd.',
  ].join('\n');
}

/**
 * @param {object} event validated Codex-hook envelope
 * @param {{ctx: object, config: {handoffDir: string, workspaceRoots: string[]}, dshHome: string,
 *   onWriterReady?: (writer: object, event: object) => void|Promise<void>,
 *   onWriterFailed?: (writer: object, event: object, error: unknown) => void|Promise<void>}} options
 */
export async function dispatchExternalQuotaEvent(event, { ctx, config, dshHome, onWriterReady = null, onWriterFailed = null }) {
  const workspace = classifyWorkspace({
    root: event.cwd,
    handoffDir: config.handoffDir,
    dshHome,
    workspaceRoots: config.workspaceRoots,
    checkHandoffPaths: false,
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
  const writer = {
    sessionId,
    workspace: workspace.workspace,
    progressPath: workspace.progressPath,
    continuePath: workspace.continuePath,
    manifestPath: workspace.manifestPath,
  };
  // The newly created DSH session may begin its first turn before prompt()
  // resolves. Bind its incident before enqueueing so its first tool call can
  // already call quota_handoff_template/validate for this incident.
  if (typeof onWriterReady === 'function') await onWriterReady(writer, event);
  try {
    await controller.prompt({
      requestId: `quota-handoff-${randomUUID()}`,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: buildExternalHandoffPrompt(event, workspace, config) }],
    }, new AbortController().signal);
  } catch (error) {
    if (typeof onWriterFailed === 'function') {
      try { await onWriterFailed(writer, event, error); } catch { /* preserve the prompt error */ }
    }
    throw error;
  }
  return writer;
}
