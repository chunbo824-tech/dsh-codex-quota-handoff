# Verification — v1.0.1

Date: 2026-12-22 (Asia/Shanghai)

## Executed

| Check | Command / action | Result |
|---|---|---|
| Unit + contract tests | `npm test` (`node --test`) on Node v24.21.0 | **19 passed, 0 failed** |
| Package contents | `npm pack --dry-run --json` | 11 files, package ~19.4 kB, no runtime dependencies |
| Release tarball | `npm pack --pack-destination dist` | `dsh-codex-quota-handoff-1.0.1.tgz` created |
| Local DSH install | `plugin_manager install_bundle` for the checkout directory | `application: applied`, enabled: true, warnings: [] |
| Live host registration | called `quota_handoff_status` from the installed plugin | `enabled: true`; workspace resolution returned the real project directory with `ok: true`; both handoff paths are inside that directory; `automaticSend: false` |
| Live working-directory resolution | same diagnostic call after installation | DSH `workingDirectory` service returned the correct project workspace for the calling agent; plugin classified it safe; expected files were `.codex-handoff/PROGRESS.md` and `.codex-handoff/CONTINUE.md` |

The live diagnostic result was used only for verification; no `PROGRESS.md` or `CONTINUE.md` was written by this test.

## Not executed / limits

- **No real Codex quota-exhaustion turn** was triggered for v1.0.1. The validation environment deliberately closed Codex to avoid network/IP risk; the structured quota result is exercised with synthetic result objects in unit tests.
- No browser screenshot of the Plugins UI was taken in this pass. The bundle manifest, locale files, valid SVG icon, install result, and live registered diagnostic tool were verified from the integrated runtime.
- GitHub Actions result is tracked after the first push; it is not claimed as a pre-push pass.
- Actual platform behavior if DSH Host crashes before `tools/post-execute` completes is not testable as a reminder (by design, no event is processed).
