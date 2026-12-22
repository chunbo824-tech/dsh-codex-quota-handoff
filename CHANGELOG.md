# Changelog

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
