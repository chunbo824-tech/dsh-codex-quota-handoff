import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchExternalQuotaEvent, buildExternalHandoffPrompt } from '../lib/external-dispatch.mjs';

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'quota-bridge-dispatch-'));
  const workspace = join(base, 'project');
  const dshHome = join(base, '.dsh');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(dshHome, { recursive: true });
  return { base, workspace, dshHome };
}

const event = {
  v: 1, id: 'a'.repeat(24), kind: 'quota_exhausted', source: 'codex-hook',
  session_id: 'thread-abc', thread_id: 'thread-abc', turn_id: 'turn-1',
  cwd: '', model: 'gpt-6.2-sol', observed_at: '2026-12-22T12:00:00.000Z',
  reset_at: '2026-12-22T13:23:56.000Z', transcript_path: 'C:\\transcripts\\x.jsonl',
  error: 'usage limit reached',
};

test('an external Codex event wakes a fresh DSH handoff-writer session in the same cwd', async () => {
  const f = fixture();
  try {
    const calls = [];
    const ctx = { get(name) { return name === 'sessionController' ? {
      create: async (request) => { calls.push(['create', request]); return { sessionId: request.sessionId }; },
      prompt: async (request, signal) => { calls.push(['prompt', request, signal?.aborted]); return { accepted: true }; },
    } : undefined; } };
    const config = { handoffDir: '.codex-handoff', workspaceRoots: [] };
    const result = await dispatchExternalQuotaEvent({ ...event, cwd: f.workspace }, {
      ctx, config, dshHome: f.dshHome,
      onWriterReady: (writer) => { calls.push(['ready', writer.sessionId]); },
    });
    assert.equal(calls[0][0], 'create');
    assert.equal(calls[0][1].cwd, realpathSync.native(f.workspace));
    assert.match(calls[0][1].sessionId, /^session-/);
    assert.equal(calls[1][0], 'ready');
    assert.equal(calls[1][1], result.sessionId, 'incident is registered before the prompt is queued');
    assert.equal(calls[2][0], 'prompt');
    assert.equal(calls[2][1].sessionId, result.sessionId);
    assert.equal(calls[2][1].mode, 'queue');
    assert.equal(calls[2][1].content[0].type, 'text');
    assert.match(calls[2][1].content[0].text, /Codex quota-handoff → DSH bridge/);
    assert.match(calls[2][1].content[0].text, /quota_handoff_resume/);
    assert.doesNotMatch(calls[2][1].content[0].text, /transcript_path|quota_handoff_template/);
    assert.equal(calls[2][2], false);
    assert.ok(result.workspace.endsWith('project'));
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a prompt admission failure invokes writer rollback without leaving a ready writer record', async () => {
  const f = fixture();
  try {
    const calls = [];
    const ctx = { get(name) { return name === 'sessionController' ? {
      create: async (request) => ({ sessionId: request.sessionId }),
      prompt: async () => { calls.push('prompt'); throw new Error('admission failed'); },
    } : undefined; } };
    const config = { handoffDir: '.codex-handoff', workspaceRoots: [] };
    await assert.rejects(dispatchExternalQuotaEvent({ ...event, cwd: f.workspace }, {
      ctx, config, dshHome: f.dshHome,
      onWriterReady: () => calls.push('ready'),
      onWriterFailed: (_writer, _event, error) => calls.push(`failed:${error.message}`),
    }), /admission failed/);
    assert.deepEqual(calls, ['ready', 'prompt', 'failed:admission failed']);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('external event workspace safety is enforced before any DSH session is created', async () => {
  const f = fixture();
  try {
    let created = false;
    const ctx = { get(name) { return name === 'sessionController' ? {
      create: async () => { created = true; return { sessionId: 'session-x' }; },
      prompt: async () => ({ accepted: true }),
    } : undefined; } };
    const config = { handoffDir: '.codex-handoff', workspaceRoots: [] };
    await assert.rejects(
      dispatchExternalQuotaEvent({ ...event, cwd: f.dshHome }, { ctx, config, dshHome: f.dshHome }),
      (err) => err.code === 'QUOTA_HANDOFF_BAD_WORKSPACE',
    );
    await assert.rejects(
      dispatchExternalQuotaEvent({ ...event, cwd: f.workspace }, {
        ctx: { get() { return undefined; } }, config, dshHome: f.dshHome,
      }),
      (err) => err.code === 'QUOTA_HANDOFF_NO_SESSION_CONTROLLER',
    );
    assert.equal(created, false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('the bridge prompt is metadata-directed and does not echo arbitrary transcript or prompt content', () => {
  const text = buildExternalHandoffPrompt(event, {
    workspace: 'D:\\work\\project',
    progressPath: 'D:\\work\\project\\.codex-handoff\\PROGRESS.md',
    continuePath: 'D:\\work\\project\\.codex-handoff\\CONTINUE.md',
  }, { enhancedEvaluation: true });
  assert.match(text, /thread-abc/);
  assert.match(text, /2026-12-22T13:23:56\.000Z/);
  assert.match(text, /work only here/i);
  assert.match(text, /does not authorize any domain action/);
});
