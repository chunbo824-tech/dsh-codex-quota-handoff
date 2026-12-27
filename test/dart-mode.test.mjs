import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dartMode } from '../vendor/dsh-codex-advisor/lib/dart-mode.mjs';

test('DART external owner is opt-in and refuses incomplete bindings', () => {
  assert.equal(dartMode({}),null);
  assert.throws(()=>dartMode({DART_EXTERNAL_WAKE:'a'}));
});

test('restart preserves a switch only for the bound instance/session/root; revoke crosses connections', t => {
  const home=mkdtempSync(join(tmpdir(),'dart-mode-'));
  const root=join(home,'project');
  mkdirSync(root);
  const env={DSH_HOME:home,DART_EXTERNAL_WAKE:'a',DART_TARGET_SESSION:'target',DART_TARGET_ROOT:root};
  const first=dartMode(env), second=dartMode(env), foreign=dartMode({...env,DART_EXTERNAL_WAKE:'b'});
  t.after(()=>{for(const x of [first,second,foreign]) x.close();rmSync(home,{recursive:true});});
  assert.throws(()=>first.set('other',root,true));
  assert.throws(()=>first.set('target',home,true));
  const armed=first.set('target',root,true);
  assert.equal(armed.state,'armed');
  assert.deepEqual(second.snapshot('target',root),armed);
  assert.equal(second.snapshot('other',root).enabled,false);
  assert.equal(second.snapshot('target',home).enabled,false);
  assert.equal(foreign.snapshot('target',root).enabled,false);
  second.set('target',null,false);
  assert.equal(first.snapshot('target',root).enabled,false);
  assert.notEqual(first.set('target',root,true).dart_revision,armed.dart_revision);
  first.set('target',root,false);
});
