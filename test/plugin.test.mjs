import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../index.js';

const dirs = [];
function tempDir() {
  const made = mkdtempSync(path.join(os.tmpdir(), 'quota-plugin-test-'));
  dirs.push(made);
  return made;
}
test.after(() => { for (const dir of dirs.reverse()) rmSync(dir, { recursive: true, force: true }); });

function setup({ root, ensure = async () => root, config = {} } = {}) {
  const post = [];
  const disposeCallbacks = [];
  const registered = new Map();
  const calls = [];
  let disposed = false;
  const ctx = {
    get(service) {
      if (service === 'workingDirectory') return { ensure: async (agent, signal) => { calls.push({ agent, signal }); return ensure(agent, signal); } };
      if (service === 'tools') return { register(def) { registered.set(def.name, def); return () => registered.delete(def.name); } };
      return undefined;
    },
    on(name, fn) {
      if (name === 'tools/post-execute') { post.push(fn); return () => { disposed = true; post.splice(post.indexOf(fn), 1); }; }
      if (name === 'dispose') { disposeCallbacks.push(fn); return () => {}; }
      return () => {};
    },
  };
  // These tests isolate the quota listener; the bundled Advisor is exercised by
  // its own fork suite and by the installed-profile verification.
  const dispose = apply(ctx, { advisor: false, externalBridge: false, ...config });
  return { post, registered, calls, dispose, isDisposed: () => disposed, emitDispose: () => disposeCallbacks.forEach((fn) => fn()) };
}

function context(root) {
  const dir = tempDir();
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  return { project: realpathSync.native(project), root: root ?? project };
}
function quotaResult(overrides = {}) {
  return {
    isError: false,
    value: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: 'Codex quota is exhausted; it resets at 2026-12-22T21:23:56.000Z', thread_id: 'thread-1', turn_id: 'turn-1', quota: { resetAt: '2026-12-22T21:23:56.000Z' }, ...overrides },
    content: [{ type: 'text', text: 'status: failed (CODEX_QUOTA_EXCEEDED)\n\nhint: wait' }],
  };
}
function execFor(project) {
  return { name: 'codex_ask', agent: { id: 'session-1' }, arguments: { workspace: project }, signal: new AbortController().signal };
}

test('quota result gets one reminder appended to existing content, no rewrite', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const feature = h.post[0];
  const exec = execFor(project);
  const result = quotaResult();
  let nextCalls = 0;
  const originalDecision = { kind: 'accept' };
  const decision = await feature(exec, result, async () => { nextCalls += 1; return originalDecision; });
  assert.equal(nextCalls, 1);
  assert.equal(decision.kind, 'accept');
  assert.equal(decision.content.length, 2);
  assert.deepEqual(decision.content[0], result.content[0]);
  assert.match(decision.content[1].text, /\[codex-quota-handoff\] QUOTA EXHAUSTED/);
  assert.ok(decision.content[1].text.includes(path.join(project, '.codex-handoff', 'PROGRESS.md')));
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].agent, exec.agent, 'ensure receives the current agent, not a guessed directory');
  assert.equal(h.calls[0].signal, exec.signal);
  assert.equal(result.content.length, 1, 'input result is not mutated');
  assert.equal(h.isDisposed(), false);
  h.dispose();
  assert.equal(h.isDisposed(), true);
  assert.equal(h.registered.has('quota_handoff_status'), false);
});

test('ordinary success, ordinary failures, and other tools are untouched', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const feature = h.post[0];
  const exec = execFor(project);
  const accepted = { kind: 'accept' };
  for (const [tool, result] of [
    ['codex_ask', { isError: false, value: { status: 'completed', answer: 'Quota is not exhausted.' }, content: [{ type: 'text', text: 'quota is not exhausted' }] }],
    ['codex_ask', { isError: false, value: { status: 'failed', code: 'CODEX_TIMEOUT' }, content: [{ type: 'text', text: 'status: failed (CODEX_TIMEOUT)' }] }],
    ['codex_status', quotaResult()],
    ['codex_quota', quotaResult()],
  ]) {
    const got = await feature({ ...exec, name: tool }, result, async () => accepted);
    assert.equal(got, accepted);
  }
  assert.equal(h.calls.length, 0);
});

test('a later block decision and a value rewrite are not corrupted', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const feature = h.post[0];
  const result = quotaResult();
  const blocked = { kind: 'block', feedback: [{ type: 'text', text: 'blocked elsewhere' }] };
  assert.equal(await feature(execFor(project), result, async () => blocked), blocked);
  const replacement = { kind: 'accept', value: { rewritten: true } };
  assert.equal(await feature(execFor(project), result, async () => replacement), replacement);
  const status = await h.registered.get('quota_handoff_status').execute({}, execFor(project));
  assert.match(status.lastInternalError, /replaced the result value/);
  assert.equal(status.lastIncident, null, 'a decision without appended reminder is not an incident');
});

test('no agent or a throwing workingDirectory service leads to a safe warning, not a profile path', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const feature = h.post[0];
  const result = quotaResult();
  const decision = await feature({ name: 'codex_poll', signal: new AbortController().signal }, result, async () => ({ kind: 'accept' }));
  assert.match(decision.content.at(-1).text, /WORKSPACE CHECK FAILED \(WORKSPACE_UNRESOLVED\)/);
  assert.ok(!decision.content.at(-1).text.includes('Workspace check: OK'));
  assert.equal(h.calls.length, 0);

  const h2 = setup({ root: project, ensure: async () => { throw new Error('directory gone'); } });
  const d2 = await h2.post[0](execFor(project), result, async () => ({ kind: 'accept' }));
  assert.match(d2.content.at(-1).text, /WORKSPACE CHECK FAILED/);
  const status = await h2.registered.get('quota_handoff_status').execute({}, execFor(project));
  assert.match(status.lastInternalError, /workingDirectory\.ensure: directory gone/);
});

test('a DSH home workspace is refused and the diagnostic reports why', async () => {
  const dir = tempDir();
  const dshHome = path.join(dir, '.dsh');
  const profile = path.join(dshHome, 'profiles', 'desktop');
  mkdirSync(profile, { recursive: true });
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  try {
    const h = setup({ root: profile });
    const exec = execFor(profile);
    const d = await h.post[0](exec, quotaResult(), async () => ({ kind: 'accept' }));
    const reminder = d.content.at(-1).text;
    assert.match(reminder, /WORKSPACE CHECK FAILED \(DSH_HOME_WORKSPACE\)/);
    assert.match(reminder, /Do NOT write PROGRESS\.md or CONTINUE\.md/);
    assert.ok(!reminder.includes(`${profile}${path.sep}.codex-handoff`));
    const report = await h.registered.get('quota_handoff_status').execute({}, exec);
    assert.equal(report.workspace.ok, false);
    assert.equal(report.workspace.code, 'DSH_HOME_WORKSPACE');
    assert.equal(report.automaticSend, false);
    assert.equal(report.lastIncident.workspaceCode, 'DSH_HOME_WORKSPACE');
  } finally {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
  }
});

test('diagnostic reports last quota event, handoff paths, and no automatic send', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const statusDef = h.registered.get('quota_handoff_status');
  assert.equal(statusDef.name, 'quota_handoff_status');
  assert.equal(statusDef.isConcurrencySafe({}), true);
  assert.equal(statusDef.parameters.type, 'object');
  const before = await statusDef.execute({}, execFor(project));
  assert.equal(before.lastIncident, null);
  assert.equal(before.workspace.ok, true);
  await h.post[0](execFor(project), quotaResult(), async () => ({ kind: 'accept' }));
  const after = await statusDef.execute({}, execFor(project));
  assert.equal(after.lastIncident.code, 'CODEX_QUOTA_EXCEEDED');
  assert.equal(after.lastIncident.tool, 'codex_ask');
  assert.equal(after.lastIncident.workspaceOk, true);
  assert.ok(after.workspace.progressPath.endsWith(path.join('.codex-handoff', 'PROGRESS.md')));
  assert.equal(after.automaticSend, false);
  const rendered = statusDef.output.render({}, after);
  assert.equal(rendered[0].type, 'text');
  assert.match(rendered[0].text, /"automaticSend": false/);
});

test('hook setup refuses to write without explicit user approval and returns a manual guide', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const setupTool = h.registered.get('quota_handoff_setup');
  assert.ok(setupTool, 'setup tool is registered');
  const before = await setupTool.execute({ action: 'status' }, execFor(project));
  assert.equal(before.ok, true);
  assert.ok(before.codexHook);
  const refused = await setupTool.execute({ action: 'install' }, execFor(project));
  assert.equal(refused.ok, false);
  assert.equal(refused.consentRequired, true);
  assert.match(refused.manualGuide, /PostModelRequest/);
  const after = await setupTool.execute({ action: 'status' }, execFor(project));
  assert.equal(after.codexHook.installed, before.codexHook.installed, 'no hook was installed without consent');
  h.dispose();
});

test('diagnostic state is scoped to the calling session, not shared across agents', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const statusDef = h.registered.get('quota_handoff_status');
  const first = execFor(project);
  const second = { ...execFor(project), agent: { id: 'session-2' } };
  await h.post[0](first, quotaResult(), async () => ({ kind: 'accept' }));
  assert.equal((await statusDef.execute({}, first)).lastIncident.code, 'CODEX_QUOTA_EXCEEDED');
  const other = await statusDef.execute({}, second);
  assert.equal(other.lastIncident, null);
  assert.deepEqual(other.pendingTurnIds, []);
});

test('late codex_poll idle is correlated with the previously observed running turn and fires once', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const feature = h.post[0];
  const statusDef = h.registered.get('quota_handoff_status');
  const ask = execFor(project);
  const running = {
    isError: false,
    value: { status: 'running', thread_id: 'thread-1', turn_id: 'turn-1' },
    content: [{ type: 'text', text: 'status: running\nthread: thread-1  turn: turn-1' }],
  };
  const accepted = { kind: 'accept' };
  assert.equal(await feature(ask, running, async () => accepted), accepted);
  assert.deepEqual((await statusDef.execute({}, ask)).pendingTurnIds, ['turn-1']);

  const idle = {
    isError: false,
    value: {
      status: 'idle', thread_id: 'thread-1', turn_id: null,
      last_failure: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: 'Codex quota is exhausted; it resets at 2026-12-22T21:23:56.000Z' },
    },
    content: [{ type: 'text', text: 'status: idle\n\nlast failure: CODEX_QUOTA_EXCEEDED - reset time...' }],
  };
  const poll = { ...ask, name: 'codex_poll', arguments: { thread_id: 'thread-1', turn_id: 'turn-1', wait_seconds: 60 } };
  const first = await feature(poll, idle, async () => accepted);
  assert.equal(first.content.length, 2);
  assert.match(first.content[1].text, /QUOTA EXHAUSTED/);
  assert.match(first.content[1].text, /old turn: turn-1/);
  assert.match(first.content[1].text, /2026-12-22T21:23:56\.000Z/);
  const state = await statusDef.execute({}, ask);
  assert.equal(state.lastIncident.tool, 'codex_poll');
  assert.equal(state.lastIncident.turnId, 'turn-1');
  assert.deepEqual(state.pendingTurnIds, []);

  const again = { kind: 'accept' };
  assert.equal(await feature(poll, idle, async () => again), again, 'the historical failure cannot notify a second time');
});

test('an idle quota record without a correlated running turn is historical noise', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const idle = {
    isError: false,
    value: { status: 'idle', last_failure: { code: 'CODEX_QUOTA_EXCEEDED' } },
    content: [{ type: 'text', text: 'status: idle\nmessage: CODEX_QUOTA_EXCEEDED' }],
  };
  const accepted = { kind: 'accept' };
  assert.equal(await h.post[0]({ ...execFor(project), name: 'codex_poll', arguments: { turn_id: 'turn-old' } }, idle, async () => accepted), accepted);
  assert.equal((await h.registered.get('quota_handoff_status').execute({}, execFor(project))).lastIncident, null);
});

test('disabled config registers nothing', () => {
  const dir = tempDir();
  const h = setup({ root: dir, config: { enabled: false } });
  assert.equal(h.post.length, 0);
  assert.equal(h.registered.size, 0);
  assert.equal(h.dispose, undefined);
});
