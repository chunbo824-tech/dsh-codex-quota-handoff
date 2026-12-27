// Explicit opt-in for a dedicated DART host. DART owns delivery and timers.
// Only the user's session-scoped switch lives here. Never store a prompt.
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';

export function dartMode(env = process.env) {
  if (env.DART_EXTERNAL_WAKE === undefined) return null;
  const { DSH_HOME: home, DART_EXTERNAL_WAKE: instance, DART_TARGET_SESSION: target,
          DART_TARGET_ROOT: root } = env;
  if (![home, instance, target, root].every(v => v?.trim()) ||
      !isAbsolute(home) || !isAbsolute(root)) throw Error('incomplete DART host binding');
  const cwd = realpathSync.native(root);
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(join(realpathSync.native(home), 'dart-mode.sqlite'));
  db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS mode (slot INTEGER PRIMARY KEY CHECK(slot=1), binding TEXT NOT NULL, enabled INTEGER NOT NULL, revision TEXT NOT NULL)');
  const binding = JSON.stringify([instance,target,cwd]);
  const read = db.prepare('SELECT * FROM mode WHERE slot=1');
  const write = db.prepare('INSERT OR REPLACE INTO mode VALUES (1,?,?,?)');
  const matches = path => {
    try { return realpathSync.native(path) === cwd; } catch { return false; }
  };
  const snapshot = (key, path) => {
    const row = read.get();
    const bound = key === target && matches(path) && row?.binding === binding;
    const enabled = Boolean(bound && row.enabled === 1);
    return { enabled, state:enabled?'armed':'off', workspace:bound?cwd:null,
      dart_revision:bound?row.revision:null, delivery_owner:'dart', due_at:null };
  };
  return {
    snapshot,
    set(key, path, enabled) {
      if (typeof enabled !== 'boolean' || key !== target || (enabled && !matches(path)))
        throw Error('invalid DART target');
      write.run(binding, Number(enabled), randomUUID());
      return snapshot(key,path);
    },
    close:()=>db.close(),
  };
}
