# Changelog

## 1.2.0 — 2026-12-22

- **Bundle Advisor inside the quota package.** The tarball now ships the `chunbo824-tech/dsh-codex-advisor` v0.12.0 runtime: `vendor/dsh-codex-advisor/` for the Host plus root `client.js` for the Advisor card/trail. `package.json` now declares `dsh.client`; the Client loader id equals the owning quota package name. An install no longer needs a separate Advisor bundle (disable the old standalone `dsh-codex-advisor` first to avoid duplicate tools/UI). `advisor` is an optional nested config object; `enabled: false` disables the whole combined bundle and `advisor: false` disables just the embedded Advisor.
- **New opt-in automatic resume** from the Advisor fork: a switch at the bottom of the Codex Advisor card labelled 手动模式 / 自动模式 (Manual mode / Automatic mode), per-DSH-session permission in memory only. Turning it on shows the red warning: “自动发送期间请勿关闭 Codex 或 DSH，不要关闭或切换代理。” After a quota failure is observed in auto mode, the bundled Advisor sends one continuation to the same bound Codex thread at exactly **5 h 01 min** (18,060,000 ms); it includes the safe `.codex-handoff/CONTINUE.md` when present and otherwise sends a generic continuation prompt. One attempt only; errors are shown in the card. Manual mode remains the default.
- Reminder wording now distinguishes manual forwarding from an authorized automatic timer and tells DSH never to claim a send it did not make.
- Tests remain 25 in this repo (quota listener, isolated from the bundled Advisor); the bundled fork has 88 tests including 8 auto-resume tests and 3 UI tests. Live installed profile was checked through the actual DSH Advisor card: switch off `Manual mode` → switch on `Automatic mode` with blue knob and red warning → restored to manual default. Codex remained unused; the 5-hour send was not real-world tested.

## 1.1.0 — 2026-12-22

- Correlate a late `codex_poll` result with `status: "idle"` and `last_failure: CODEX_QUOTA_EXCEEDED` to the running turn observed earlier for the same DSH session. Pending turns are one-shot and never trigger on an old, re-polled failure. A `codex_ask` result is never accepted as this idle shape.
- Scope `lastIncident`, `lastError`, and pending-turn correlation per DSH session. The diagnostic only describes the calling session, and it updates only after a reminder is actually appended (a value-rewrite/block decision is not reported as delivered).
- Follow existing symlinks/junctions for the handoff directory and both destination files; refuse a path whose resolved existing ancestor leaves the workspace (`HANDOFF_PATH_UNSAFE`).
- Correct source attribution: compatibility is verified against the `chunbo824-tech/dsh-codex-advisor` fork at code commit `51e5637` (upstream base `4a46f0a`; current main `a8683ea` only docs/metadata), whose per-call `cwd` and `allowedCwdRoots` are fork-only. Public upstream v0.11.17 has neither; the reminder and docs now distinguish both.
- Tests expanded from 19 to 25.

## 1.0.1 — 2026-12-22

- Fix `pathInside()` to use the path implementation selected by its `platform` argument. This makes the Windows-style containment test pass on Linux CI; native runtime behavior is unchanged.
- First GitHub Actions CI exposed the cross-platform test failure; this patch is the green follow-up release.

## 1.0.0 — 2026-12-22

- Initial public release.
- Detect `CODEX_QUOTA_EXCEEDED` in `codex_ask` / `codex_poll` results from `dsh-codex-advisor`.
- Append one manual-handoff reminder to the same tool result for the current DSH session.
- Resolve the workspace through DSH's `workingDirectory` service and refuse to prescribe handoff paths inside DSH home/profile or outside an optional allowlist.
- Add read-only `quota_handoff_status` diagnostic.
- Original SVG icon, English/Chinese display metadata, tests, design note, and MIT license.
