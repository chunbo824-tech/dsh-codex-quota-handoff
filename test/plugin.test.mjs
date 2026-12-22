import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  const dispose = apply(ctx, config);
  return { post, registered, calls, dispose, isDisposed: () => disposed, emitDispose: () => disposeCallbacks.forEach((fn) => fn()) };
}

function context(root) {
  const dir = tempDir();
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  return { project, root: root ?? project };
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

test('disabled config registers nothing', () => {
  const dir = tempDir();
  const h = setup({ root: dir, config: { enabled: false } });
  assert.equal(h.post.length, 0);
  assert.equal(h.registered.size, 0);
  assert.equal(h.dispose, undefined);
});
