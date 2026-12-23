import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirsFor, eventFromCodexHook, processHookInput } from '../hook/codex-hook.mjs';
import { ExternalCodexBridge, listPendingEvents, validateBridgeEvent } from '../lib/external-bridge.mjs';

const HOOK = fileURLToPath(new URL('../hook/codex-hook.mjs', import.meta.url));
const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const quotaPayload = {
  hook_event_name: 'PostModelRequest',
  session_id: 'thread-abc-123',
  turn_id: 'turn-1',
  cwd: 'D:\\work\\demo',
  model: 'gpt-6.2-sol',
  transcript_path: 'C:\\Users\\example\\.codex\\sessions\\x.jsonl',
  status: 'failed',
  error: "You've hit your usage limit. It resets at 2026-12-22T13:23:56.000Z.",
  prompt: 'PRIVATE_USER_PROMPT',
};

test('the Codex hook narrows structured quota failures without carrying prompts', () => {
  const event = eventFromCodexHook(quotaPayload, { now: NOW });
  assert.ok(event);
  assert.equal(event.kind, 'quota_exhausted');
  assert.equal(event.source, 'codex-hook');
  assert.equal(event.session_id, 'thread-abc-123');
  assert.equal(event.turn_id, 'turn-1');
  assert.equal(event.cwd, 'D:\\work\\demo');
  assert.equal(event.reset_at, '2026-12-22T13:23:56.000Z');
  assert.match(event.id, /^[a-f0-9]{24}$/);
  assert.equal(JSON.stringify(event).includes('PRIVATE_USER_PROMPT'), false);
  assert.equal(JSON.stringify(event).includes('usage limit'), false, 'raw error text must not leave the hook');
  assert.equal(Object.hasOwn(event, 'error'), false);
  assert.equal(eventFromCodexHook({ ...quotaPayload, status: 'completed' }), null);
  assert.equal(eventFromCodexHook({ ...quotaPayload, hook_event_name: 'Stop' }), null);
  assert.equal(eventFromCodexHook({ ...quotaPayload, error: 'HTTP 429 rate limit exceeded; retry soon' }), null);
  assert.equal(eventFromCodexHook({ ...quotaPayload, session_id: '' }), null);
});

test('bridge validation rejects extra raw error data and overlong identifiers', () => {
  const event = eventFromCodexHook(quotaPayload, { now: NOW });
  assert.equal(validateBridgeEvent(event), true);
  assert.equal(validateBridgeEvent({ ...event, error: 'sensitive raw provider error' }), false);
  assert.equal(validateBridgeEvent({ ...event, session_id: 'x'.repeat(257) }), false);
  assert.equal(validateBridgeEvent({ ...event, cwd: 'relative/path' }), false);
});

test('hook writes metadata-only diagnostics explaining filter outcomes without payload text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-hook-diag-'));
  try {
    processHookInput(quotaPayload, { dshHome: dir, now: NOW });
    processHookInput({ ...quotaPayload, status: 'completed' }, { dshHome: dir, now: NOW });
    processHookInput({ ...quotaPayload, error: 'network timeout' }, { dshHome: dir, now: NOW });
    const file = join(dirsFor(dir).root, 'hook-diagnostics.ndjson');
    const lines = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(lines.map((line) => line.reason), ['accepted', 'not-failed', 'no-quota-signal']);
    assert.equal(lines[0].outcome, 'spooled');
    assert.equal(lines[0].event_name, 'PostModelRequest');
    assert.equal(lines[0].error_matches_quota, true);
    const all = JSON.stringify(lines);
    assert.equal(all.includes('PRIVATE_USER_PROMPT'), false);
    assert.equal(all.includes('thread-abc-123'), false);
    assert.equal(all.includes('D:\\\\work\\\\demo'), false);
    assert.equal(all.includes("You've hit your usage limit"), false);
    assert.equal(all.includes('network timeout'), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the standalone Codex hook consumes PostModelRequest on stdin and spools an event', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-hook-'));
  try {
    const payload = JSON.stringify(quotaPayload);
    execFileSync(process.execPath, [HOOK, dir], { input: payload, timeout: 8000 });
    const pending = listPendingEvents(dir);
    assert.equal(pending.length, 1);
    const event = JSON.parse(readFileSync(pending[0], 'utf8'));
    assert.equal(event.session_id, 'thread-abc-123');
    assert.equal(event.reset_at, '2026-12-22T13:23:56.000Z');
    assert.ok(validateBridgeEvent(event));
    // A second identical hook invocation is idempotent (same deterministic filename).
    execFileSync(process.execPath, [HOOK, dir], { input: payload, timeout: 8000 });
    assert.equal(listPendingEvents(dir).length, 1);
    assert.equal(readdirSync(dirsFor(dir).inbox).filter((n) => n.endsWith('.tmp')).length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the DSH bridge consumes each pending event once and moves it to processed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-bridge-'));
  try {
    const path = processHookInput(quotaPayload, { dshHome: dir, now: NOW });
    assert.ok(path);
    assert.equal(listPendingEvents(dir).length, 1);
    const seen = [];
    const bridge = new ExternalCodexBridge({
      dshHome: dir,
      now: () => NOW,
      onEvent: async (event) => { seen.push(event); },
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {},
    });
    await bridge.tick();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].session_id, 'thread-abc-123');
    assert.equal(listPendingEvents(dir).length, 0);
    assert.equal(readdirSync(dirsFor(dir).processed).length, 1);
    await bridge.tick();
    assert.equal(seen.length, 1, 'a processed event is never handled again');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failed bridge consumer quarantines the event instead of looping forever', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-bridge-'));
  try {
    processHookInput(quotaPayload, { dshHome: dir, now: NOW });
    let calls = 0;
    const bridge = new ExternalCodexBridge({
      dshHome: dir,
      now: () => NOW,
      onEvent: async () => { calls += 1; throw new Error('no DSH session service'); },
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {},
    });
    await bridge.tick();
    assert.equal(calls, 1);
    assert.equal(listPendingEvents(dir).length, 0);
    assert.equal(readdirSync(dirsFor(dir).rejected).filter((n) => n.endsWith('.json')).length, 2);
    await bridge.tick();
    assert.equal(calls, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
