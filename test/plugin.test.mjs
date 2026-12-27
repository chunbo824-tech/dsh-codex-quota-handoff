import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply, inject } from '../index.js';
import { processHookInput } from '../hook/codex-hook.mjs';
import { readDartRecovery, resolveDartRecovery } from '../lib/dart-recovery.mjs';
import { AdvisorManager } from '../vendor/dsh-codex-advisor/lib/manager.mjs';
import { inject as advisorInject } from '../vendor/dsh-codex-advisor/index.js';

const dirs = [];
function tempDir() {
  const made = mkdtempSync(path.join(os.tmpdir(), 'quota-plugin-test-'));
  dirs.push(made);
  return made;
}
test.after(() => { for (const dir of dirs.reverse()) rmSync(dir, { recursive: true, force: true }); });

function setup({ root, ensure = async () => root, config = {}, sessionController = undefined } = {}) {
  const post = [];
  const disposeCallbacks = [];
  const registered = new Map();
  const calls = [];
  let disposed = false;
  const ctx = {
    get(service) {
      if (service === 'workingDirectory') return { ensure: async (agent, signal) => { calls.push({ agent, signal }); return ensure(agent, signal); } };
      if (service === 'tools') return { register(def) { registered.set(def.name, def); return () => registered.delete(def.name); } };
      if (service === 'sessionController') return sessionController;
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
  const dispose = apply(ctx, { advisor: false, externalBridge: false, enhancedEvaluation: true, ...config });
  return { post, registered, calls, dispose, isDisposed: () => disposed, emitDispose: () => disposeCallbacks.forEach((fn) => fn()) };
}

test('quota and bundled Advisor declare the Connection services used by owner-admission routes', () => {
  for (const services of [inject, advisorInject]) {
    assert.ok(services.includes('tools'));
    assert.ok(services.includes('connection'));
    assert.ok(services.includes('connection.authentication'));
  }
});

function context(root) {
  const dir = tempDir();
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  return { project: realpathSync.native(project), root: root ?? project };
}
function quotaResult(overrides = {}) {
  const resetAt = new Date(Date.now() + 3600000).toISOString();
  return {
    isError: false,
    value: { status: 'failed', code: 'CODEX_QUOTA_EXCEEDED', message: `Codex quota is exhausted; it resets at ${resetAt}`, thread_id: 'thread-1', turn_id: 'turn-1', quota: { resetAt }, ...overrides },
    content: [{ type: 'text', text: 'status: failed (CODEX_QUOTA_EXCEEDED)\n\nhint: wait' }],
  };
}

const dartPython = process.env.DART_TEST_PYTHON;
const dartTests = process.env.DART_TEST_TESTS ?? fileURLToPath(new URL('../../dart-core/tests/', import.meta.url));

function dartBinding(project) {
  const database = path.join(project, 'state # recovery.sqlite');
  const fixture = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'from test_p4_resume import ARTIFACT, FakeVerifier, make_plan',
    'from dart_core.runtime import LocalRuntime',
    'with LocalRuntime(sys.argv[2], sys.argv[3], trusted_verifier=FakeVerifier()) as runtime:',
    '    runtime.load_plan("load", make_plan())',
    '    work = runtime.start_worker("work", "work")["attempt_id"]',
    '    runtime.submit_candidate("candidate", work, [ARTIFACT])',
    '    verifier = runtime.start_verifier("verifier", "work")["attempt_id"]',
    '    runtime.complete("complete", verifier, {"verifier_ok": True})',
    '    follow = runtime.start_worker("follow", "follow")["attempt_id"]',
    '    effect = runtime.prepare_effect("prepare", follow, "publish-report", {})',
    '    runtime.record_effect_receipt("receipt", effect["id"], "unknown", follow)',
  ].join('\n');
  execFileSync(dartPython, ['-I', '-B', '-c', fixture, dartTests, database, project]);
  return { pythonExecutable: dartPython, workspaces: [{ workspace: project, database, projectId: 'p4-project', taskId: 'follow' }] };
}

async function observeQuota(host, exec) {
  const result = quotaResult();
  return host.post[0](exec, result, async () => ({ kind: 'accept', content: result.content }));
}

test('the quota handoff has a read-only default and fails closed without a DART binding', async () => {
  const { project } = context();
  const host = setup({ root: project, config: { enhancedEvaluation: undefined } });
  const exec = execFor(project);
  const decision = await observeQuota(host, exec);
  assert.match(decision.content.at(-1).text, /quota_handoff_resume/);
  assert.doesNotMatch(decision.content.at(-1).text, /PROGRESS\.md|quota_handoff_template/);
  assert.equal(host.registered.has('quota_handoff_template'), false);
  assert.equal(host.registered.has('quota_handoff_validate'), false);
  const result = await host.registered.get('quota_handoff_resume').execute({}, exec);
  assert.equal(result.primary_code, 'E_DART_UNBOUND');
  host.dispose();
});

test('both handoff modes return the same SQLite context regardless of the supplemental documents', { skip: !dartPython }, async () => {
  const { project } = context();
  const exec = execFor(project);
  const dartRecovery = dartBinding(project);
  const ordinary = setup({ root: project, config: { enhancedEvaluation: false, dartRecovery } });
  const enhanced = setup({ root: project, config: { enhancedEvaluation: true, dartRecovery } });
  try {
    await observeQuota(ordinary, exec);
    await observeQuota(enhanced, exec);
    const baseline = await ordinary.registered.get('quota_handoff_resume').execute({}, exec);
    assert.equal(baseline.ok, true, JSON.stringify(baseline));
    assert.match(baseline.package.context, /Exercise atomic checkpoints/);
    assert.match(baseline.package.context, /task="work" status="completed"/);
    assert.match(baseline.package.context, /verdict="passed"/);
    assert.match(baseline.package.context, /outcome="unknown"/);
    assert.match(baseline.package.context, /dispatch_allowed=false/);
    assert.match(baseline.package.context, /SAFE NEXT STEPS/);
    const { lastIncident } = await enhanced.registered.get('quota_handoff_status').execute({}, exec);
    writeValidContract(project, lastIncident);
    const docs = await enhanced.registered.get('quota_handoff_validate').execute({}, exec);
    assert.equal(docs.ok, true, JSON.stringify(docs));
    const withDocs = await enhanced.registered.get('quota_handoff_resume').execute({}, exec);
    assert.deepEqual(withDocs.package, baseline.package);
    rmSync(path.join(project, '.codex-handoff', 'CONTINUE.md'));
    const withMissingDocs = await enhanced.registered.get('quota_handoff_resume').execute({}, exec);
    assert.deepEqual(withMissingDocs.package, baseline.package);
  } finally {
    ordinary.dispose();
    enhanced.dispose();
  }
});

test('the authorized timer rereads SQLite at wake and sends only the mechanical handoff', { skip: !dartPython }, async () => {
  const { project } = context();
  const binding = dartBinding(project);
  const dart = resolveDartRecovery(binding);
  const database = binding.workspaces[0].database;
  const unavailableDatabase = `${database}.offline`;
  const queued = [];
  const ctx = { get: (service) => service === 'sessionController' ? { prompt: async (request) => queued.push(request) } : undefined };
  const manager = new AdvisorManager({ ctx, config: {}, store: {}, readRecovery: (root) => readDartRecovery(dart, root) });
  manager.autoWorkspaceForSession = () => project;
  try {
    for (const key of ['usable', 'missing-at-wake']) {
      manager.setAutoMode(key, true);
      manager.auto.noteFailure(key, { workspace: project, failedAt: new Date().toISOString(), resetAt: new Date(Date.now() + 60000).toISOString() });
    }
    await manager.checkAutoHandoffs();
    assert.equal(manager.autoStateFor('usable').state, 'waiting');
    assert.equal(manager.autoStateFor('missing-at-wake').state, 'waiting');
    await manager.auto.fire('usable');
    assert.equal(queued.length, 0);
    const due = Date.now() + 121000;
    manager.auto.now = () => due;
    await manager.auto.fire('usable');
    assert.equal(queued.length, 1);
    assert.match(queued[0].content[0].text, /<RESUME version="1">/);
    assert.doesNotMatch(queued[0].content[0].text, /codex_ask|CONTINUE\.md/);
    renameSync(database, unavailableDatabase);
    await manager.auto.fire('missing-at-wake');
    assert.equal(manager.autoStateFor('missing-at-wake').state, 'failed');
    assert.equal(queued.length, 1);
  } finally {
    await manager.dispose();
  }
});
function execFor(project) {
  return { name: 'codex_ask', agent: { id: 'session-1' }, arguments: { workspace: project }, signal: new AbortController().signal };
}

function writeValidContract(project, incident) {
  const dir = path.join(project, '.codex-handoff');
  mkdirSync(dir, { recursive: true });
  const nextText = 'Read project.md and verify the accepted fixture task before claiming any result.';
  const progress = [
    '# PROGRESS — contract fixture', '',
    '## 项目目标与边界',
    'The project goal is to verify the contract fixture from the accepted project brief, without inventing any result.',
    'This block is intentionally detailed enough to serve as a usable new-window handoff: it names the goal, boundary, authority, actual phase, task status, evidence and next step so a new Codex conversation does not need to reread an old long chat.',
    '', '## 权威输入',
    'project.md is the current authoritative brief. All status below must be consistent with it. The constraint is that no test or fetch may be claimed as executed unless its actual command/output evidence is recorded by the new window.', '',
    '## 当前阶段与任务状态',
    'phase-1 is active: one accepted task, no in-progress, rework, blocked or not-started tasks.',
    '', '## 已验证与证据',
    'The project brief exists; this is the only fact currently recorded as verified.', '',
    '## 变更文件',
    'Only handoff files were written; no project source was changed.', '',
    '## 测试与未验证',
    'No project test has been run; verification after the next action remains an explicit unknown.', '',
    '## 阻塞与下一步', '- No blocker.', `- ${nextText}`, '',
  ].join('\n');
  const cont = [
    '# CONTINUE — new Codex window', '', `Work only here: ${project}`, 'Read PROGRESS.md and MANIFEST.json first.', '',
    '## 开工定位', '- Start in phase-1 and read project.md for the current task boundary.', '',
    '## 当前任务', '- Verify the accepted fixture task only; do not expand the task scope.', '',
    '## 约束和授权', '- Workspace writes only; anything outside this project is unauthorized.', '',
    '## 第一步', nextText, '',
    '## 不要做', '- Do not retry an exhausted old thread or claim an unrun test passed.', '',
  ].join('\n');
  const projectBytes = Buffer.from('Current fixture brief: verify the accepted task.\n');
  writeFileSync(path.join(project, 'project.md'), projectBytes);
  writeFileSync(path.join(dir, 'PROGRESS.md'), progress);
  writeFileSync(path.join(dir, 'CONTINUE.md'), cont);
  // Avoid filesystem mtime granularity making a write made in the same
  // millisecond as failed_at look older on Linux CI.
  const afterFailure = new Date(Date.parse(incident.failedAt ?? incident.at) + 2000);
  for (const name of ['PROGRESS.md', 'CONTINUE.md']) utimesSync(path.join(dir, name), afterFailure, afterFailure);
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const manifest = {
    schema: 'dsh.codex.quota-handoff', version: '1.0.0',
    incident: { id: incident.incidentId, failed_at: incident.failedAt ?? incident.at, reset_at: incident.resetAt ?? null },
    workspace: project, generated_at: new Date().toISOString(),
    project: {
      name: 'Contract fixture project', goal: 'Verify the new-window handoff contract fixture using only observed evidence.',
      constraints: ['stay inside this workspace', 'do not invent test results'],
      authoritative_inputs: [{ path: 'project.md', role: 'current fixture brief', sha256: hash(projectBytes) }],
    },
    phase: { id: 'phase-1', summary: 'One accepted task; no blockers; the fixture is ready for the documented next check.' },
    tasks: { source: 'project.md', as_of: new Date().toISOString(), total: 1, accepted: ['T0 fixture task'], in_progress: [], rework: [], blocked: [], not_started: [] },
    changes: ['No project source changed; only .codex-handoff files were written.'],
    tests: ['No project test was run; recorded as unverified, not as pass.'],
    verified: [{ claim: 'The project brief exists and was read.', evidence: 'project.md' }],
    unverified: [{ item: 'Whether the next check succeeds', reason: 'It has not been run in this handoff.' }],
    blockers: [],
    next_step: { id: 'N1', text: nextText },
    files: {
      progress: { path: 'PROGRESS.md', bytes: Buffer.byteLength(progress), sha256: hash(progress) },
      continue: { path: 'CONTINUE.md', bytes: Buffer.byteLength(cont), sha256: hash(cont) },
    },
  };
  writeFileSync(path.join(dir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  utimesSync(path.join(dir, 'MANIFEST.json'), afterFailure, afterFailure);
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

test('contract template and validator tools bind the current incident and reject missing files', async () => {
  const { project } = context();
  const h = setup({ root: project });
  const exec = execFor(project);
  await h.post[0](exec, quotaResult(), async () => ({ kind: 'accept' }));
  const templateDef = h.registered.get('quota_handoff_template');
  const validateDef = h.registered.get('quota_handoff_validate');
  assert.ok(templateDef && validateDef, 'contract generation and validation tools are registered');
  const template = await templateDef.execute({}, exec);
  assert.equal(template.ok, true);
  assert.equal(template.contract.version, '1.0.0');
  const status = await h.registered.get('quota_handoff_status').execute({}, exec);
  assert.equal(template.template.manifest.incident.id, status.lastIncident.incidentId);
  assert.equal(template.template.manifest.workspace, project);
  assert.match(template.template.progress, /@@填写:/);
  assert.match(template.template.continue, /@@填写:/);
  assert.equal(template.template.manifest.project.authoritative_inputs.length, 1);
  const validation = await validateDef.execute({}, exec);
  assert.equal(validation.ok, false);
  assert.equal(validation.validation.primary_code, 'E_FILE_MISSING');
  assert.equal(status.handoffContract.validation.primary_code, 'E_FILE_MISSING');
  assert.equal(status.handoffContract.validation.expected_enforced, true);

  writeValidContract(project, status.lastIncident);
  const passed = await validateDef.execute({}, exec);
  assert.equal(passed.ok, true, JSON.stringify(passed.validation?.errors?.slice(0, 3)));
  assert.equal(passed.validation.expected_enforced, true);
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
  const stillRefused = await setupTool.execute({ action: 'install', userApproved: true }, execFor(project));
  assert.equal(stillRefused.ok, false, 'a model-supplied userApproved flag alone is not trusted authorization');
  assert.equal(stillRefused.consentRequired, true);
  const optIn = setup({ root: project, config: { allowHookSetup: true } });
  const needsActualConsent = await optIn.registered.get('quota_handoff_setup').execute({ action: 'install' }, execFor(project));
  assert.equal(needsActualConsent.ok, false);
  optIn.dispose();
  const after = await setupTool.execute({ action: 'status' }, execFor(project));
  assert.equal(after.codexHook.installed, before.codexHook.installed, 'no hook was installed without consent');
  h.dispose();
});

test('external bridge registers the writer incident before prompt so its first template call succeeds', async () => {
  const { project } = context();
  const dshHome = tempDir();
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  let h;
  let templateResult = null;
  const sessionController = {
    create: async (request) => ({ sessionId: request.sessionId }),
    prompt: async (request) => {
      // This runs synchronously from sessionController.prompt, before it
      // resolves. The writer must already see its incident here.
      templateResult = await h.registered.get('quota_handoff_template').execute({}, { agent: { id: request.sessionId } });
      return { accepted: true };
    },
  };
  try {
    h = setup({ root: project, config: { externalBridge: true, workspaceRoots: [project] }, sessionController });
    const path = processHookInput({
      hook_event_name: 'PostModelRequest', status: 'failed', session_id: 'ext-thread', turn_id: 'ext-turn',
      cwd: project, error: "You've hit your usage limit.",
    }, { dshHome });
    assert.ok(path, 'fixture hook event was spooled');
    const event = JSON.parse(readFileSync(path, 'utf8'));
    const deadline = Date.now() + 5000;
    while (!templateResult && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(templateResult, 'the bridge should consume the event and call prompt');
    assert.equal(templateResult.ok, true, JSON.stringify(templateResult));
    assert.equal(templateResult.template.manifest.incident.id, event.id);
    assert.equal(templateResult.template.manifest.incident.failed_at, event.observed_at);
  } finally {
    h?.dispose();
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
  }
});

test('external bridge removes the writer incident when prompt admission fails', async () => {
  const { project } = context();
  const dshHome = tempDir();
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  let h;
  let writerId = null;
  const sessionController = {
    create: async (request) => { writerId = request.sessionId; return { sessionId: request.sessionId }; },
    prompt: async () => { throw new Error('admission failed'); },
  };
  try {
    h = setup({ root: project, config: { externalBridge: true, workspaceRoots: [project] }, sessionController });
    const path = processHookInput({
      hook_event_name: 'PostModelRequest', status: 'failed', session_id: 'ext-thread-2', turn_id: 'ext-turn-2',
      cwd: project, error: "You've hit your usage limit.",
    }, { dshHome });
    assert.ok(path);
    const event = JSON.parse(readFileSync(path, 'utf8'));
    const deadline = Date.now() + 5000;
    while (!writerId && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(writerId, 'prompt was attempted');
    // Let the bridge finish its rejection/quarantine path.
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(event.id.length, 24);
    const state = h.registered.get('quota_handoff_template').execute({}, { agent: { id: writerId } });
    const result = await state;
    assert.equal(result.ok, false);
    assert.equal(result.primary_code, 'E_NO_INCIDENT', 'failed prompt must not leave consumable incident binding');
  } finally {
    h?.dispose();
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
  }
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
