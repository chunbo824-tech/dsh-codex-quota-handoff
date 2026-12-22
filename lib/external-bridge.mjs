/**
 * DSH-side consumer for the local Codex hook spool.
 *
 * The bridge is a directory, not a listening socket: the Codex-side hook writes
 * one JSON file atomically, and this watcher claims it after DSH is running.
 * That keeps the transport local, authenticated by filesystem ownership, and
 * usable when DSH was not running at the exact moment of the Codex failure.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dirsFor } from '../hook/codex-hook.mjs';

const EVENT_RE = /^[a-f0-9]{24}\.json$/;

export function validateBridgeEvent(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.v !== 1 || event.kind !== 'quota_exhausted' || event.source !== 'codex-hook') return false;
  if (typeof event.id !== 'string' || !/^[a-f0-9]{24}$/.test(event.id)) return false;
  if (typeof event.session_id !== 'string' || !event.session_id.trim()) return false;
  if (typeof event.cwd !== 'string' || !event.cwd.trim()) return false;
  if (event.id !== `${event.id}`) return false;
  return true;
}

function eventPathSet(dir) {
  try { return new Set(readdirSync(dir).filter((name) => EVENT_RE.test(name))); } catch { return new Set(); }
}

export function listPendingEvents(dshHome) {
  const dirs = dirsFor(dshHome);
  let names = [];
  try { names = readdirSync(dirs.inbox).filter((name) => EVENT_RE.test(name)).sort(); } catch { return []; }
  const processed = eventPathSet(dirs.processed);
  return names.filter((name) => !processed.has(name)).map((name) => join(dirs.inbox, name));
}

function moveUnique(source, dir, name) {
  mkdirSync(dir, { recursive: true });
  let target = join(dir, name);
  for (let n = 1; existsSync(target); n += 1) target = join(dir, `${name}.${n}`);
  renameSync(source, target);
  return target;
}

export class ExternalCodexBridge {
  constructor({ dshHome, onEvent, pollMs = 1000, setTimer = setInterval, clearTimer = clearInterval, log = () => {} }) {
    if (typeof onEvent !== 'function') throw new TypeError('ExternalCodexBridge requires onEvent');
    this.dshHome = dshHome;
    this.onEvent = onEvent;
    this.pollMs = pollMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.log = log;
    this.timer = null;
    this.busy = false;
    this.stopped = false;
  }

  start() {
    if (this.timer) return;
    const dirs = dirsFor(this.dshHome);
    for (const dir of [dirs.root, dirs.inbox, dirs.processed, dirs.rejected]) mkdirSync(dir, { recursive: true });
    this.stopped = false;
    this.timer = this.setTimer(() => { void this.tick(); }, this.pollMs);
    this.timer?.unref?.();
    void this.tick();
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      for (const source of listPendingEvents(this.dshHome)) {
        if (this.stopped) break;
        await this.consume(source);
      }
    } finally { this.busy = false; }
  }

  async consume(source) {
    const dirs = dirsFor(this.dshHome);
    const name = source.split(/[\\/]/).pop();
    let event;
    try {
      event = JSON.parse(readFileSync(source, 'utf8'));
      if (!validateBridgeEvent(event)) throw new Error('invalid bridge event');
      await this.onEvent(event);
      moveUnique(source, dirs.processed, name);
      this.log('info', { event: 'external-quota-event-consumed', id: event.id, cwd: event.cwd, sessionId: event.session_id });
    } catch (error) {
      try {
        const detail = { at: new Date().toISOString(), error: String(error?.message ?? error).slice(0, 500), event: event ?? null };
        writeFileSync(join(dirs.rejected, `${name}.error.json`), JSON.stringify(detail));
        moveUnique(source, dirs.rejected, name);
      } catch { /* keep an unconsumed file for a later retry if quarantine also fails */ }
      this.log('warn', { event: 'external-quota-event-failed', id: event?.id ?? null, message: String(error?.message ?? error) });
    }
  }
}
