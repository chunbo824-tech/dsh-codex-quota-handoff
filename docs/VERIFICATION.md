# Verification — v1.1.0

Date: 2026-12-22 (Asia/Shanghai)

## Executed

| Check | Command / action | Result |
|---|---|---|
| Unit + contract tests | `npm test` (`node --test`) on Node v24.21.0, Windows | **25 passed, 0 failed** |
| Package contents | `npm pack --dry-run --json` | 12 files, no runtime dependencies |
| Release tarball | `npm pack --pack-destination dist` | `dsh-codex-quota-handoff-1.1.0.tgz` created |
| Local DSH install | `plugin_manager` installs the checkout directory into DSH 0.3.0-rc.4; `set_plugin` recomposes | `application: applied`, enabled: true, warnings: [] |
| Live host registration | called `quota_handoff_status` from the installed plugin | `enabled: true`; workspace resolution returned the real project directory with `ok: true`; both handoff paths are inside it; `automaticSend: false`; `pendingTurnIds: []` |
| Local installed version | `quota_handoff_status.source.version` after recomposition | `1.1.0` |
| Prior CI baseline | GitHub Actions run on the v1.0.1 commit `a40ab75` | Linux Node 22 and 24 both succeeded (19 tests at that revision) |
| Final CI result | GitHub Actions for v1.1.0 | Recorded after push; see the v1.1.0 release notes / Actions tab for the actual result of this revision |

## Audit follow-up checks

The external review of commit `a40ab75` identified two main gaps plus two smaller issues. All were reproduced from source/tests and addressed:

1. **Late idle poll:** `codex_poll` after the turn leaves the active map returns `status:"idle"` with only `last_failure` holding `CODEX_QUOTA_EXCEEDED`. v1.0.1 ignored it. v1.1.0 tracks a `running` result's `turn_id` per DSH session and accepts a late idle failure only when it matches that pending turn (and thread where provided) exactly once. A historical failure with no pending watch, a wrong turn/thread, a second poll, or the same shape from `codex_ask` is ignored. Tests cover each branch.
2. **Advisor contract/provenance:** public upstream `Awenforever/dsh-codex-advisor` tag `v0.11.17` and main `4a46f0a` have no per-call `cwd` or `allowedCwdRoots`. The actual local dependency is the fork `chunbo824-tech/dsh-codex-advisor` main at code commit `51e5637` (parent `4a46f0a`; current main `a8683ea` is docs/metadata only), whose package still says `version: 0.11.17` but adds those features. README and DESIGN now describe both interfaces, identify the fork as the compatibility baseline, and avoid telling upstream v0.11.17 users to pass nonexistent options. The upstream project remains credited and licensed.
3. **Junction/symlink escape:** `classifyWorkspace` now resolves every existing component of `.codex-handoff`, `PROGRESS.md`, and `CONTINUE.md`; an existing junction/symlink resolves outside the workspace (or is dangling) → `HANDOFF_PATH_UNSAFE` and no paths are emitted. This is a pre-flight check only; the eventual file writer must still enforce its own confinement.
4. **Session-isolated diagnostics and update timing:** `lastIncident`/`lastError`/pending turns live in a per-DSH-agent Map. `lastIncident` is written only after an accept decision has actually appended the reminder. A different session cannot see another's `lastIncident`; a blocked or value-rewritten decision leaves `lastIncident` null.

## Not executed / limits

- **No real Codex quota-exhaustion turn** was triggered for v1.1.0. Codex was deliberately left closed because of a network/IP-risk decision; the structured quota results (direct and delayed-idle) are exercised with synthetic fixtures. File generation by DSH and continuation success in a real fresh Codex window therefore remain unmeasured.
- Browser screenshot of the Plugins UI was not taken. Bundle manifest, locales, SVG icon, install result, and the live registered diagnostic tool were verified from the integrated runtime.
- The plugin does not enforce model behavior; it appends an instruction. Whether DSH writes both files is checked by the user.
- A real `codex_ask → running → quota failure → later codex_poll idle` sequence was not run (would require Codex/real quota); the result shapes come from the inspected Advisor source and are simulated in unit tests.
