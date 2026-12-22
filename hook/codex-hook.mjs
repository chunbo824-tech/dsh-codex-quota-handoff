#!/usr/bin/env node
/**
 * Codex lifecycle hook for the DSH quota-handoff bridge.
 *
 * It only reacts to Codex's structured PostModelRequest failure payload. It
 * writes a small event envelope (never the prompt or transcript contents) to
 * the local DSH spool. The hook never talks to the network.
 *
 * Invocation from Codex hooks.json (command handler, JSON on stdin):
 *   node "<install-dir>/codex-hook.mjs" "<dsh-home>"
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HOOK_EVENT = 'PostModelRequest';
export const QUOTA_PATTERN = /(?:usage\s*limit|usage_limit|quota|insufficient_quota|usagelimitexceeded|sessionbudgetexceeded|额度)/i;

function iso(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return value === null || value === undefined ? '' : String(value);
}

/** Extract a reset time only when it is explicit in the failure payload. */
export function resetAtFromPayload(payload) {
  const direct = payload?.resetAt ?? payload?.reset_at ?? payload?.quota?.resetAt ?? payload?.rate_limit?.resetAt
    ?? payload?.rateLimits?.resetAt;
  const directIso = iso(direct);
  if (directIso) return directIso;
  const errorText = textOf(payload?.error ?? payload?.message ?? '');
  const isoMatch = errorText.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/);
  if (isoMatch) {
    const parsed = iso(isoMatch[0]);
    if (parsed) return parsed;
  }
  const epochMatch = errorText.match(/\b(?:resetAt|reset_at|resets? at|until)\s*[:=]?\s*(\d{10,13})\b/i);
  if (epochMatch) return iso(Number(epochMatch[1]));
  return null;
}

/** Narrow Codex's structured hook input to a quota-exhaustion handoff event. */
export function eventFromCodexHook(payload, { now = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.hook_event_name !== HOOK_EVENT) return null;
  if (String(payload.status ?? '').toLowerCase() !== 'failed') return null;
  const errorText = [textOf(payload.error), textOf(payload.error_message), textOf(payload.message)].filter(Boolean).join('\n');
  if (!QUOTA_PATTERN.test(errorText)) return null;
  const bounded = (value, max) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;
  const sessionId = bounded(payload.session_id, 256);
  if (!sessionId) return null;
  const threadId = bounded(payload.thread_id ?? payload.session_id, 256);
  const turnId = bounded(payload.turn_id, 256);
  const cwd = bounded(payload.cwd, 1024);
  if (!cwd || !(isAbsolute(cwd) || win32.isAbsolute(cwd))) return null;
  const transcriptPath = bounded(payload.transcript_path, 4096);
  const observedAt = iso(now) ?? new Date().toISOString();
  const resetAt = resetAtFromPayload(payload);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([sessionId, threadId, turnId, errorText.replace(/\s+/g, ' ').trim()]))
    .digest('hex').slice(0, 24);
  return {
    v: 1,
    id: fingerprint,
    kind: 'quota_exhausted',
    source: 'codex-hook',
    hook_event: HOOK_EVENT,
    observed_at: observedAt,
    session_id: sessionId,
    thread_id: threadId,
    turn_id: turnId,
    cwd,
    model: bounded(payload.model, 128),
    transcript_path: transcriptPath,
    reset_at: resetAt,
  };
}

/**
 * Metadata-only diagnostic for the hook invocation boundary. Never include
 * identifiers, cwd, transcript, prompt, or provider error text here.
 */
export function diagnoseHookPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { reason: 'not-object' };
  const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name.slice(0, 64) : null;
  const status = typeof payload.status === 'string' ? payload.status.slice(0, 32) : null;
  const errorText = [textOf(payload.error), textOf(payload.error_message), textOf(payload.message)].filter(Boolean).join('\n');
  const base = {
    event_name: eventName,
    status,
    error_present: Boolean(errorText),
    error_length: Math.min(errorText.length, 1000000),
    error_matches_quota: QUOTA_PATTERN.test(errorText),
  };
  if (eventName !== HOOK_EVENT) return { ...base, reason: 'unexpected-event' };
  if (String(payload.status ?? '').toLowerCase() !== 'failed') return { ...base, reason: 'not-failed' };
  if (!base.error_matches_quota) return { ...base, reason: 'no-quota-signal' };
  if (typeof payload.session_id !== 'string' || !payload.session_id.trim()) return { ...base, reason: 'missing-session-id' };
  const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
  if (!cwd || !(isAbsolute(cwd) || win32.isAbsolute(cwd))) return { ...base, reason: 'missing-or-relative-cwd' };
  return { ...base, reason: 'accepted' };
}

function writeHookDiagnostic(dshHome, summary, now) {
  try {
    const root = bridgeRoot(dshHome);
    mkdirSync(root, { recursive: true });
    appendFileSync(join(root, 'hook-diagnostics.ndjson'), JSON.stringify({ at: new Date(now).toISOString(), ...summary }) + '\n');
  } catch { /* diagnostics must never break the hook */ }
}

export function bridgeRoot(dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return join(resolve(dshHome), 'codex-quota-handoff');
}

export function dirsFor(dshHome) {
  const root = bridgeRoot(dshHome);
  return { root, inbox: join(root, 'inbox'), processed: join(root, 'processed'), rejected: join(root, 'rejected'), log: join(root, 'hook.ndjson') };
}

export function writeEvent(event, { dshHome = process.env.DSH_HOME || join(homedir(), '.dsh'), now = Date.now() } = {}) {
  if (!event || typeof event.id !== 'string' || !/^[a-f0-9]{24}$/.test(event.id)) throw new Error('invalid Codex bridge event id');
  const dirs = dirsFor(dshHome);
  for (const dir of [dirs.root, dirs.inbox, dirs.processed, dirs.rejected]) mkdirSync(dir, { recursive: true });
  const target = join(dirs.inbox, `${event.id}.json`);
  const temp = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  const envelope = { ...event, received_at: new Date(now).toISOString() };
  try {
    writeFileSync(temp, JSON.stringify(envelope));
    renameSync(temp, target); // same-directory atomic publish; repeated events overwrite harmlessly
    try { appendFileSync(dirs.log, JSON.stringify({ at: envelope.received_at, id: event.id, session_id: event.session_id, cwd: event.cwd, reset_at: event.reset_at }) + '\n'); } catch { /* logging is optional */ }
    return target;
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

export function processHookInput(input, { dshHome = process.env.DSH_HOME || join(homedir(), '.dsh'), now = Date.now() } = {}) {
  let payload;
  try { payload = typeof input === 'string' ? JSON.parse(input) : input; }
  catch {
    writeHookDiagnostic(dshHome, { reason: 'invalid-json', input_bytes: typeof input === 'string' ? input.length : 0 }, now);
    return null;
  }
  const event = eventFromCodexHook(payload, { now });
  const diagnostic = diagnoseHookPayload(payload);
  if (!event) {
    writeHookDiagnostic(dshHome, diagnostic, now);
    return null;
  }
  try {
    const path = writeEvent(event, { dshHome, now });
    writeHookDiagnostic(dshHome, { ...diagnostic, outcome: 'spooled' }, now);
    return path;
  } catch (error) {
    writeHookDiagnostic(dshHome, { ...diagnostic, outcome: 'write-error', error_code: String(error?.code ?? error?.name ?? 'ERROR').slice(0, 64) }, now);
    throw error;
  }
}

function main() {
  try {
    const input = readFileSync(0, 'utf8');
    if (input.trim()) processHookInput(input, { dshHome: process.argv[2] || undefined });
  } catch { /* fail open: a hook problem must not break Codex */ }
}

const invokedDirectly = (() => {
  try { return pathToFileURL(fileURLToPath(import.meta.url)).href === pathToFileURL(resolve(process.argv[1])).href; } catch { return false; }
})();
if (invokedDirectly) main();
