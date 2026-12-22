import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  codexHookStatus,
  hooksJsonPath,
  installCodexHook,
  installedHookScript,
  manualCodexHookGuide,
  removeCodexHook,
} from '../lib/codex-hook-install.mjs';

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'quota-hook-install-'));
  const codexHome = join(base, '.codex');
  const dshHome = join(base, '.dsh');
  mkdirSync(codexHome, { recursive: true });
  return { base, codexHome, dshHome };
}

test('hook installer merges one PostModelRequest handler without touching other hooks', () => {
  const f = fixture();
  try {
    const file = hooksJsonPath(f.codexHome);
    writeFileSync(file, JSON.stringify({
      description: 'mine',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node existing.mjs' }] }] },
    }));
    const a = installCodexHook({ ...f, nodeExecutable: 'node' });
    assert.equal(a.ok, true);
    assert.ok(existsSync(a.backup));
    assert.ok(existsSync(installedHookScript(f.dshHome)));
    let doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(doc.description, 'mine');
    assert.equal(doc.hooks.Stop.length, 1, 'unrelated hook preserved');
    assert.equal(doc.hooks.PostModelRequest.length, 1);
    assert.match(doc.hooks.PostModelRequest[0].hooks[0].command, /codex-hook\.mjs/);
    assert.equal(doc.hooks.PostModelRequest[0].hooks[0].timeout, 15);
    const status = codexHookStatus(f);
    assert.equal(status.installed, true);
    assert.equal(status.scriptExists, true);
    assert.equal(status.trust, 'unverified-by-plugin');

    installCodexHook({ ...f, nodeExecutable: 'node' });
    doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(doc.hooks.PostModelRequest.length, 1, 'install is idempotent');

    const removed = removeCodexHook({ codexHome: f.codexHome });
    assert.equal(removed.removed, true);
    doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(doc.hooks.PostModelRequest, undefined);
    assert.equal(doc.hooks.Stop.length, 1);
    assert.equal(codexHookStatus(f).installed, false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('hook installer fails loudly on malformed existing Codex hooks JSON', () => {
  const f = fixture();
  try {
    writeFileSync(hooksJsonPath(f.codexHome), '{ not json');
    assert.throws(() => installCodexHook({ ...f, nodeExecutable: 'node' }), /not valid JSON/);
    assert.match(readFileSync(hooksJsonPath(f.codexHome), 'utf8'), /not json/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('removing our handler preserves other handlers that share its matcher group and group metadata', () => {
  const f = fixture();
  try {
    installCodexHook({ ...f, nodeExecutable: 'node' });
    const file = hooksJsonPath(f.codexHome);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const ours = doc.hooks.PostModelRequest[0].hooks[0];
    doc.hooks.PostModelRequest = [{
      matcher: 'model=example*',
      description: 'keep this metadata',
      hooks: [ours, { type: 'command', command: 'node another-watcher.mjs', timeout: 9 }],
    }];
    writeFileSync(file, JSON.stringify(doc));
    const removed = removeCodexHook({ codexHome: f.codexHome });
    assert.equal(removed.removed, true);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(after.hooks.PostModelRequest.length, 1);
    assert.equal(after.hooks.PostModelRequest[0].matcher, 'model=example*');
    assert.equal(after.hooks.PostModelRequest[0].description, 'keep this metadata');
    assert.deepEqual(after.hooks.PostModelRequest[0].hooks, [{ type: 'command', command: 'node another-watcher.mjs', timeout: 9 }]);
    assert.equal(codexHookStatus(f).installed, false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('hook installer refuses non-array PostModelRequest instead of discarding it', () => {
  const f = fixture();
  try {
    const file = hooksJsonPath(f.codexHome);
    writeFileSync(file, JSON.stringify({ hooks: { PostModelRequest: { custom: true } } }));
    assert.throws(() => installCodexHook({ ...f, nodeExecutable: 'node' }), (error) => error.code === 'CODEX_HOOKS_SHAPE');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).hooks, { PostModelRequest: { custom: true } });
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('manual guide explains how to complete setup without granting computer use', () => {
  const f = fixture();
  try {
    const status = codexHookStatus(f);
    assert.equal(status.setupRequired, true);
    assert.equal(status.trust, 'unverified-by-plugin');
    const guide = manualCodexHookGuide(f.dshHome);
    assert.match(guide, /自动配置未获授权/);
    assert.match(guide, /PostModelRequest/);
    assert.match(guide, /hooks\.json/);
    assert.match(guide, /Hooks/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});
