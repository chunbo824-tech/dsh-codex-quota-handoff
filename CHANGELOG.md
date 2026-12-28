# Changelog

## 1.6.2 — 2026-12-28

- Add DSH 0.4.0-rc.1 to the existing host range. DART Core stays at 0.2.0. Live quota recovery remains unverified.

## 1.6.1 — 2026-12-24

- **Advisor auto-mode route fix for DSH 0.3.0-rc.5.** Declare `connection` and `connection.authentication` in both the quota plugin and bundled Advisor `inject` lists. The host resolves `Connection.admit` authentication through the caller-bound service proxy; without those dependencies the Advisor routes threw `cannot get property "connection.authentication" without inject` and returned 401.
- Verified on an isolated packaged Desktop Host 0.3.0-rc.5 without a profile inject overlay: the owner-authenticated `/auto` route returned 200 (`enabled: true`, `state: "armed"`), snapshots were scoped to the target session, the sibling stayed off, and disable restored `off`. Quota + Advisor tests: 49/49.

## 1.6.0

- Read the verified DART recovery package for both quota incident paths. The timer refreshes it before notifying the authorized DSH session. Task execution remains with DART.
- Enable the previous full-document workflow with `enhancedEvaluation: true`. The old document contract governs supplemental documents.

## 1.5.2 — 2026-12-23

- Add a metadata-only `hook-diagnostics.ndjson` at the Codex hook boundary: event name, status, presence/length of an error, whether the quota keyword matched, filter reason, and spool write error code. It never records source ids, cwd, prompt, transcript, provider error text, or any raw payload. This distinguishes "hook not invoked" from "invoked but filtered" at the next natural quota failure without synthetic delivery.

## 1.5.1 — 2026-12-23

- **External bridge ordering fix.** Register the new writer session's quota incident before calling `sessionController.prompt` (the DSH host can start processing the queued message before the admission promise resolves). This makes the writer's first `quota_handoff_template` / `quota_handoff_validate` call see the current incident instead of `E_NO_INCIDENT`. If prompt admission fails, the writer incident binding is removed and marked failed.
- New regressions call the template synchronously inside `prompt()` and verify failure cleanup. Re-ran the reporter's isolated tests: plugin chain passes with `OBSERVED template during prompt admission: ready`; real DSH 0.3.0-rc.4 host passes with `templateOk:true`, one queued message, three handoff files and no outbound attempts.

## 1.5.0 — security hardening from independent review (not yet re-reviewed)

- **Hook mutations require a user-set config gate.** `allowHookSetup` defaults to `false`; the model-supplied `userApproved` argument alone can no longer install/remove hooks. Hook merging now strips only our own handlers and preserves other handlers, matcher metadata and groups; non-array/unrecognized structures are rejected. Backups and temp files use exclusive unique names.
- **External bridge is now opt-in.** Default `externalBridge:false`; enabling it requires an explicit non-empty `workspaceRoots` allowlist. Hook events no longer include raw provider error text, must be absolute-cwd, bounded, have no unknown fields, and older than 24h are quarantined. Failed-event quarantine records only IDs, not the event body.
- **Workspace binding.** Automatic failures use the actual bound Codex thread cwd instead of re-reading the session's current cwd; preflight failures carry the resolved cwd. At due time Advisor verifies the DSH session workspace via `workingDirectory.get` equals the verified handoff workspace and sends an explicit `cwd` in the continuation prompt (resolved from same-bound workspace). `keysForWorkspace` no longer case-folds on POSIX.
- **Snapshot consistency.** The contract validator now opens bounded files through file descriptors, rejects symlinked authoritative-input ancestors/oversized inputs, requires canonical ISO times, duplicate task entries, and returns the validated text snapshot used directly by the wake prompt instead of re-reading files.
- **Route authorization.** Advisor HTTP routes now require successful DSH `connection.admit` with an owner principal on every platform; missing admission service fails closed (503). Removed desktop deployment-shape bypass and the cross-plugin prefix route cleanup. Snapshot no longer spawns app-server.
- **Package allowlist.** npm now ships only runtime/vendor runtime/`docs/HANDOFF-CONTRACT.md`/README/CHANGELOG/LICENSE; internal verification docs, local reports, vendor READMEs and historical docs are excluded.
- Existing v1.4.0 release assets and data in old npm tarballs were NOT rewritten; treat them as pre-fix.

## 1.4.0 — 2026-12-22

- **Hard new-window handoff contract v1.0.0.** Auto mode no longer arms on "two non-empty fresh files". It requires `PROGRESS.md`, `CONTINUE.md` and `MANIFEST.json` and runs deterministic contract validation. The manifest binds the current incident, failed/reset time, workspace, project goal/constraints, current authoritative-input hashes, phase, complete task status buckets, evidence arrays, next step, and SHA-256/byte count of both Markdown bodies. PROGRESS must contain the seven exact required headings; CONTINUE the five. Placeholders, stale mtimes (<= failed_at), wrong incident, missing inputs, wrong hashes, cross-file mismatches, or empty sections fail with `E_*` errors.
- **Generation tools.** `quota_handoff_template` returns incident-specific manifest + Markdown skeletons; `quota_handoff_validate` returns `ok`/`primary_code`/`errors`/fixes. Manual reminders and external Hook writer prompts now require the three files, use `quota_handoff_template`, then `quota_handoff_validate`. `quota_handoff_status` includes current contract validation. An invalid bundle leaves auto mode at `waiting_handoff`; the due-time callback revalidates before prompting DSH to `codex_ask(new_thread:true)`.
- **Same gate in both repos.** Advisor v0.14.0 adds `lib/handoff-contract.mjs`, shares its incident id with the quota status, records `handoff_validation` in auto state (UI shows the primary code), and updates the auto prompt to require a contract-validated bundle. This release adds the contract doc, templates, validator tests, and preserves the v1.3 dual-entry/loop behavior.
- **Review boundary.** A NEW Codex window on `gpt-6.2-sol` wrote the design draft; DSH reviewed and implemented the deterministic content gate. The draft's durable trusted ledger, CAS/token receipts, semantic verification and atomic submission control plane were deliberately NOT claimed in v1.0.0. Validation proves shape, freshness, references and byte integrity; it cannot prove prose truth or authorization. Evidence/unknowns remain explicit, and high-stakes claims need review.

## 1.3.0 — 2026-12-22

- **Two entry paths.** The original DSH `codex_ask`/`codex_poll` listener remains. A new Codex-facing `PostModelRequest` hook narrows structured `status:failed` quota errors and writes a local metadata-only event (`session_id/turn_id/cwd/model/observed_at/reset_at/transcript_path`; no prompt/transcript content) to `$DSH_HOME/codex-quota-handoff/inbox`. The DSH file-spool watcher consumes each event once; quarantines failures.
- **DSH bridge / external writer.** A non-DSH-started Codex failure wakes a fresh DSH session in the same cwd through `sessionController.create` + `prompt`, asking DSH to read the transcript and write `PROGRESS.md` and `CONTINUE.md`; it is not asked to call Codex. Unit and live synthetic tests verified that flow, including an evidence-first writer that refused to trust an unverified transcript claim.
- **First-deployment consent gate.** New `quota_handoff_setup` tool (`status` / `install` / `remove`) checks and merges a single `$CODEX_HOME/hooks.json` `PostModelRequest` handler and copies the standalone hook script. `install` returns `consentRequired:true, stopConversation:true` plus a manual guide unless `userApproved:true`; the DSH agent must first ask the user once for the computer-operation/config permission, then let Codex review/trust the hook. Plugin never claims it can confirm Codex trust from disk.
- **Advisor v0.13.0 file-gated loop.** Auto mode now records `waiting_handoff` only; it arms no timer until both handoff files are fresh, non-empty, regular non-symlink files inside the workspace. When present: due at `resetAt + 1 minute`, fallback 5h01m (18,060,000ms). At due, Advisor wakes the authorized DSH session via `sessionController.prompt`; DSH calls `codex_ask(new_thread:true)` in the same DSH workspace and passes the CONTINUE text. It never silently reuses the old quota-exhausted thread. A new quota failure must produce fresh files before the next wait. External hook failures match DSH sessions authorized for the same workspace; duplicate DSH-path/hook events are skipped while a cycle is pending.
- **UI/provider updates.** New `waiting_handoff` status and revised copy; auto workspace is captured when the switch is enabled; `autoHandoffDir` syncs with quota `handoffDir`. `quota_handoff_status` reports external-bridge/hook state. Tests: quota **36** (was 25); bundled Advisor **89** (was 88). Live DSH verification: synthetic hook wrote metadata to spool → bridge handled 1 → new DSH writer session → both files created; Codex Settings → Hooks reviewed the real command and the user-authorized computer operation turned Trust on. **Not verified in this pass:** an actual 5h01m/new-thread auto cycle (quota had reset before the final code was live; real quota exhaustion would require consuming another 5h window).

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
