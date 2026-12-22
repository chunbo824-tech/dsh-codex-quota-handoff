# Changelog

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
