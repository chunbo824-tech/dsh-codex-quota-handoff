import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoResume } from '../vendor/dsh-codex-advisor/lib/auto.mjs';

for (const delay of [2147483646,2147483647,2147483648,95167954756,18060000]) {
  test('bounded, fenced wake ' + delay, async () => {
    let now = 1700000000000, calls = 0;
    const due = now + delay, timers = [];
    const auto = new AutoResume({now:()=>now, onDue:async()=>{calls++},
      setTimer(fn,ms){timers.push({fn,ms}); return timers.length},
      clearTimer(id){timers[id-1].cancelled=true}});
    auto.setEnabled('a',true);
    auto.noteFailure('a',{failedAt:new Date(now).toISOString(),
      resetAt:delay===18060000?null:new Date(due-60000).toISOString()});
    auto.markHandoffReady('a');
    const old = timers[0];
    assert.equal(old.ms,Math.min(delay,2147483647));
    now -= 500;
    await old.fn();
    assert.ok(old.cancelled);
    while(now < due-1) {
      const t=timers.at(-1);
      assert.ok(t.ms>0 && t.ms<=2147483647);
      now=Math.min(due-1,now+t.ms);
      await t.fn();
    }
    assert.equal(calls,0);
    now=due;
    await old.fn();
    assert.equal(calls,0);
    const current=timers.at(-1);
    await Promise.all([current.fn(),current.fn()]);
    assert.equal(calls,1);
    auto.dispose();
  });
}
