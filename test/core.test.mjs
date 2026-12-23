import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import {
  buildReminder,
  classifyWorkspace,
  ConfigError,
  detectQuotaFailure,
  matchPendingQuota,
  pathInside,
  resolveConfig,
  statusReport,
  trackPendingTurns,
} from '../lib/core.js';

const temporary = [];
function tempDir(parent = os.tmpdir()) {
  const made = mkdtempSync(path.join(parent, 'quota-handoff-test-'));
  temporary.push(made);
  return made;
}
after(() => {
  for (const dir of temporary.reverse()) rmSync(dir, { recursive: true, force: true });
});

const quotaValue = {
  status: 'failed',
  code: 'CODEX_QUOTA_EXCEEDED',
  message: 'Codex quota is exhausted; it resets at 2026-12-22T21:23:56.000Z',
  thread_id: 'thread-abc',
  turn_id: 'turn-def',
  quota: { resetAt: '2026-12-22T21:23:56.000Z' },
};
const failure = (tool = 'codex_ask', value = quotaValue) => ({
  isError: false,
  value,
  content: [{ type: 'text', text: 'status: failed (CODEX_QUOTA_EXCEEDED)' }],
});

test('config defaults and validation are deterministic', () => {
  assert.deepEqual(resolveConfig(), { enabled: true, handoffDir: '.codex-handoff', workspaceRoots: [], externalBridge: false, allowHookSetup: false, enhancedEvaluation: false });
  assert.equal(resolveConfig({ enabled: false }).enabled, false);
  assert.equal(resolveConfig({ handoffDir: 'docs\\handoff' }).handoffDir, 'docs/handoff');
  for (const value of [
    null, [], 'x', { enabled: 'yes' }, { handoffDir: '../outside' }, { handoffDir: '/absolute' },
    { handoffDir: 'C:\\absolute' }, { handoffDir: '' }, { workspaceRoots: ['relative'] },
    { workspaceRoots: 'C:\\work' }, { unknown: true }, { externalBridge: true },
    { allowHookSetup: 'yes' }, { enhancedEvaluation: 'yes' },
  ]) {
    // null means "no config" and is intentionally accepted.
    if (value === null) assert.deepEqual(resolveConfig(null), resolveConfig());
    else assert.throws(() => resolveConfig(value), ConfigError);
  }
});

test('external bridge is opt-in and requires an explicit workspace allowlist', () => {
  const roots = [process.cwd()];
  const config = resolveConfig({ externalBridge: true, workspaceRoots: roots });
  assert.equal(config.externalBridge, true);
  assert.equal(config.workspaceRoots.length, 1);
  assert.equal(resolveConfig().externalBridge, false);
  assert.equal(resolveConfig().allowHookSetup, false);
});

test('only structured quota failures from side-effecting Codex tools trigger', () => {
  const exec = { name: 'codex_ask' };
  assert.equal(detectQuotaFailure(exec, failure()).code, 'CODEX_QUOTA_EXCEEDED');
  assert.equal(detectQuotaFailure({ name: 'codex_poll' }, failure('codex_poll')).tool, 'codex_poll');
  assert.equal(detectQuotaFailure({ name: 'codex_status' }, failure('codex_status')), null);
  assert.equal(detectQuotaFailure({ name: 'bash' }, failure('bash')), null);
  assert.equal(detectQuotaFailure(exec, { isError: false, content: [{ type: 'text', text: 'We discussed quota.' }] }), null);
  assert.equal(detectQuotaFailure(exec, { isError: false, value: { status: 'completed', answer: 'quota is a word', quota: { allowed: true } }, content: [] }), null);
  assert.equal(detectQuotaFailure(exec, { isError: false, value: { status: 'completed', answer: 'example: status: failed (CODEX_QUOTA_EXCEEDED)' }, content: [{ type: 'text', text: 'example: status: failed (CODEX_QUOTA_EXCEEDED)' }] }), null);
  assert.equal(detectQuotaFailure(exec, { isError: false, value: { status: 'completed', last_failure: { code: 'CODEX_QUOTA_EXCEEDED' } }, content: [] }), null);
  assert.equal(detectQuotaFailure(exec, { isError: false, value: { status: 'failed', code: 'CODEX_TIMEOUT' }, content: [] }), null);
  assert.equal(detectQuotaFailure(exec, { isError: true, error: { info: { code: 'CODEX_QUOTA_EXCEEDED' }, message: 'quota' }, content: [] }).code, 'CODEX_QUOTA_EXCEEDED');
});

test('quota metadata and reset time are extracted without prompts or answers', () => {
  const hit = detectQuotaFailure({ name: 'codex_ask' }, failure());
  assert.deepEqual(hit, {
    code: 'CODEX_QUOTA_EXCEEDED', tool: 'codex_ask',
    resetAt: '2026-12-22T21:23:56.000Z', threadId: 'thread-abc', turnId: 'turn-def',
  });
  const messageOnly = detectQuotaFailure({ name: 'codex_ask' }, {
    isError: false, value: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: 'Codex quota is exhausted; resets at 2026-12-22T21:23:56Z' }, content: [],
  });
  assert.equal(messageOnly.resetAt, '2026-12-22T21:23:56.000Z');
  const noReset = detectQuotaFailure({ name: 'codex_ask' }, {
    isError: false, value: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: 'quota exhausted', thread_id: 'bad id with spaces' }, content: [],
  });
  assert.equal(noReset.resetAt, null);
  assert.equal(noReset.threadId, null);
});

test('a failed turn polled late as idle is correlated once with the observed running turn', () => {
  const pending = new Map();
  const ask = { name: 'codex_ask', arguments: {} };
  const running = { isError: false, value: { status: 'running', thread_id: 'thread-1', turn_id: 'turn-1' }, content: [] };
  const idle = {
    isError: false,
    value: {
      status: 'idle', thread_id: 'thread-1', turn_id: null,
      last_failure: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: 'Codex quota is exhausted; it resets at 2026-12-22T21:23:56Z' },
    },
    content: [{ type: 'text', text: 'status: idle\n\nlast failure: CODEX_QUOTA_EXCEEDED' }],
  };
  const poll = { name: 'codex_poll', arguments: { thread_id: 'thread-1', turn_id: 'turn-1' } };
  assert.equal(detectQuotaFailure(poll, idle, { pending }), null); // no pending yet: historical failure is ignored
  trackPendingTurns(ask, running, pending);
  assert.equal(pending.size, 1);
  assert.equal(detectQuotaFailure(ask, idle, { pending }), null, 'only codex_poll may consume this idle shape');
  const hit = detectQuotaFailure(poll, idle, { pending });
  assert.equal(hit.code, 'CODEX_QUOTA_EXCEEDED');
  assert.equal(hit.tool, 'codex_poll');
  assert.equal(hit.turnId, 'turn-1');
  assert.equal(hit.resetAt, '2026-12-22T21:23:56.000Z');
  assert.ok(matchPendingQuota(poll, idle, pending));
  trackPendingTurns(poll, idle, pending);
  assert.equal(pending.size, 0);
  assert.equal(detectQuotaFailure(poll, idle, { pending }), null, 'a re-polled old failure cannot notify twice');
});

test('an idle failure only matches its own turn and thread', () => {
  const pending = new Map([
    ['thread-1\0turn-1', { key: 'thread-1\0turn-1', threadId: 'thread-1', turnId: 'turn-1' }],
  ]);
  const idle = { isError: false, value: { status: 'idle', thread_id: 'thread-1', last_failure: { code: 'CODEX_QUOTA_EXCEEDED' } }, content: [] };
  assert.equal(detectQuotaFailure({ name: 'codex_poll', arguments: { thread_id: 'thread-1', turn_id: 'turn-2' } }, idle, { pending }), null);
  assert.equal(detectQuotaFailure({ name: 'codex_poll', arguments: { thread_id: 'thread-2', turn_id: 'turn-1' } }, idle, { pending }), null);
  assert.ok(detectQuotaFailure({ name: 'codex_poll', arguments: { thread_id: 'thread-1', turn_id: 'turn-1' } }, idle, { pending }));
  assert.ok(detectQuotaFailure({ name: 'codex_poll', arguments: {} }, idle, { pending }), 'a sole pending turn on the reported thread is unambiguous');
  const two = new Map(pending);
  two.set('thread-1\0turn-2', { key: 'thread-1\0turn-2', threadId: 'thread-1', turnId: 'turn-2' });
  assert.equal(detectQuotaFailure({ name: 'codex_poll', arguments: {} }, idle, { pending: two }), null);
});

test('workspace classification rejects DSH home and paths outside the allowlist', () => {
  const base = tempDir();
  const dshHome = path.join(base, '.dsh');
  const project = path.join(base, 'work', 'demo');
  const profile = path.join(dshHome, 'profiles', 'desktop');
  mkdirSync(project, { recursive: true });
  mkdirSync(profile, { recursive: true });

  const good = classifyWorkspace({ root: project, handoffDir: '.codex-handoff', dshHome });
  assert.equal(good.ok, true);
  assert.equal(good.workspace, realpathSync.native(project));
  assert.equal(good.progressPath, path.join(realpathSync.native(project), '.codex-handoff', 'PROGRESS.md'));
  assert.equal(good.continuePath, path.join(realpathSync.native(project), '.codex-handoff', 'CONTINUE.md'));

  const profileResult = classifyWorkspace({ root: profile, handoffDir: '.codex-handoff', dshHome });
  assert.equal(profileResult.ok, false);
  assert.equal(profileResult.code, 'DSH_HOME_WORKSPACE');

  const blocked = classifyWorkspace({ root: project, handoffDir: '.codex-handoff', dshHome, workspaceRoots: [path.join(base, 'other')] });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'OUTSIDE_ALLOWED_WORKSPACES');

  const allowed = classifyWorkspace({ root: project, handoffDir: '.codex-handoff', dshHome, workspaceRoots: [path.join(base, 'work')] });
  assert.equal(allowed.ok, true);
  assert.deepEqual(classifyWorkspace({ root: '', handoffDir: '.codex-handoff', dshHome }), { ok: false, code: 'WORKSPACE_UNRESOLVED', workspace: null });
  assert.equal(pathInside('C:\\work', 'C:\\WORK\\demo', 'win32'), true);
  assert.equal(pathInside('C:\\work', 'C:\\work2\\demo', 'win32'), false);
});

test('existing junctions or symlinks at the handoff directory cannot escape the workspace', (t) => {
  const base = tempDir();
  const project = path.join(base, 'project');
  const outside = path.join(base, 'outside');
  mkdirSync(project, { recursive: true });
  mkdirSync(outside, { recursive: true });
  try {
    symlinkSync(outside, path.join(project, '.codex-handoff'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.skip('the filesystem denies creating test junctions or symlinks');
    return;
  }
  const options = { root: project, handoffDir: '.codex-handoff', dshHome: path.join(base, '.dsh') };
  const result = classifyWorkspace(options);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'HANDOFF_PATH_UNSAFE');
  assert.equal('progressPath' in result, false);
  assert.equal(classifyWorkspace({ ...options, checkHandoffPaths: false }).ok, true);
});

test('enhanced reminder gives exact supplemental file paths and a DART resume entry', () => {
  const base = tempDir();
  const project = path.join(base, 'work', 'demo');
  mkdirSync(project, { recursive: true });
  const ws = classifyWorkspace({ root: project, handoffDir: '.codex-handoff', dshHome: path.join(base, '.dsh') });
  const text = buildReminder(detectQuotaFailure({ name: 'codex_ask' }, failure()), ws, { enhancedEvaluation: true });
  assert.match(text, /QUOTA EXHAUSTED/);
  assert.match(text, /Do not retry/);
  assert.match(text, /Workspace check: OK/);
  assert.ok(text.includes(ws.progressPath));
  assert.ok(text.includes(ws.continuePath));
  assert.ok(text.includes('2026-12-22T21:23:56.000Z'));
  assert.match(text, /quota_handoff_resume/);
  assert.match(text, /do not invoke Codex tools/);
  assert.match(text, /supplemental notes/);
});

test('unsafe or missing workspace blocks file guidance instead of using process.cwd', () => {
  const base = tempDir();
  const dshHome = path.join(base, '.dsh');
  const profile = path.join(dshHome, 'profiles', 'desktop');
  mkdirSync(profile, { recursive: true });
  const unsafe = classifyWorkspace({ root: profile, handoffDir: '.codex-handoff', dshHome });
  const text = buildReminder(detectQuotaFailure({ name: 'codex_ask' }, failure()), unsafe);
  assert.match(text, /WORKSPACE CHECK FAILED \(DSH_HOME_WORKSPACE\)/);
  assert.match(text, /Do NOT write PROGRESS\.md or CONTINUE\.md/);
  assert.match(text, /profile directory/);
  assert.ok(!text.includes(`${profile}${path.sep}.codex-handoff`));
  assert.ok(!text.includes('Workspace check: OK'));

  const missing = buildReminder(detectQuotaFailure({ name: 'codex_ask' }, failure()), classifyWorkspace({ handoffDir: '.codex-handoff', dshHome }));
  assert.match(missing, /WORKSPACE CHECK FAILED \(WORKSPACE_UNRESOLVED\)/);
  assert.ok(!missing.includes('.codex-handoff\\PROGRESS.md'));
});

test('status report exposes metadata and no secret prompt text', () => {
  const hit = detectQuotaFailure({ name: 'codex_ask' }, failure());
  const workspace = { ok: true, code: 'OK', workspace: 'X', handoffDir: 'X/y', progressPath: 'X/y/PROGRESS.md', continuePath: 'X/y/CONTINUE.md' };
  const state = { lastIncident: { at: 'now', tool: hit.tool, code: hit.code, resetAt: hit.resetAt, threadId: hit.threadId, turnId: hit.turnId, workspaceOk: true, workspaceCode: 'OK' }, lastError: null };
  const report = statusReport({ config: resolveConfig(), state, workspace });
  assert.equal(report.enabled, true);
  assert.equal(report.automaticSend, false);
  assert.equal(report.workspace.progressPath, 'X/y/PROGRESS.md');
  assert.equal(report.lastIncident.code, 'CODEX_QUOTA_EXCEEDED');
  assert.deepEqual(report.pendingTurnIds, []);
  assert.ok(!JSON.stringify(report).includes('answer'));
});
