# Changelog

## 1.0.0 — 2026-12-22

- Initial public release.
- Detect `CODEX_QUOTA_EXCEEDED` in `codex_ask` / `codex_poll` results from `dsh-codex-advisor`.
- Append one manual-handoff reminder to the same tool result for the current DSH session.
- Resolve the workspace through DSH's `workingDirectory` service and refuse to prescribe handoff paths inside DSH home/profile or outside an optional allowlist.
- Add read-only `quota_handoff_status` diagnostic.
- Original SVG icon, English/Chinese display metadata, tests, design note, and MIT license.
