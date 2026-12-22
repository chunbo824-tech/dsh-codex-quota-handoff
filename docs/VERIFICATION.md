# Verification — v1.2.0 (historical; see v1.3.0-VERIFICATION.md for current)

Date: 2026-12-22 (Asia/Shanghai)

## Executed

| Check | Command / action | Result |
|---|---|---|
| Quota-layer tests | `npm test` (`node --test`) on Node v24.21.0, Windows | **25 passed, 0 failed** (isolated with `advisor:false` so they stay fast and local) |
| Bundled Advisor tests | `node --test --test-force-exit test/*.test.mjs` in the fork source at `09f907a` | **88 passed, 0 failed**; 8 new auto-resume tests, 3 client tests |
| Package payload | `npm pack --dry-run --json` | `dsh-codex-quota-handoff@1.2.0`: 37 files, 143,826 bytes packed / 480,030 unpacked; includes `client.js`, `vendor/dsh-codex-advisor/lib/auto.mjs`, `vendor/.../PROVENANCE.md`, both locales and the Advisor Host. No third-party npm dependencies |
| Local DSH install | DSH 0.3.0-rc.4 profile, old standalone Advisor bundle disabled first, quota `set_plugin` on the updated linked checkout | `application: applied`; quota Host `fiberPhase: active`; tools `codex_*` and `quota_handoff_status` registered once |
| Live Host diagnostic | called installed `quota_handoff_status` | `source.version: 1.2.0`; workspace `ok: true` at `D:\评估\2026-12-21\github-pc-agent`; both handoff paths inside; `pendingTurnIds: []`; `automaticSend: false` (the quota listener field) |
| Legacy settings preserved | one-off config-editor migration while swapping bundles | Prior standalone Advisor settings (custom `codexCommand`, 2 `allowedCwdRoots`, `fallbackModel`, `danger-full-access`, instructions) copied into the quota entry's nested `advisor` config; temporary migrator bundle then removed (`application: applied`) |
| Live UI — default | inspected the real Codex Advisor card after combined Host reload | `Codex Advisor v0.12.0`; switch off; right label **Manual mode**; warning hidden |
| Live UI — authorized | used the real switch’s Toggle action once | Switch blue / on; label **Automatic mode**; red text rendered: “Do not close Codex or DSH, or close/switch your proxy, during automatic sending.”; muted “waiting for a quota interruption event” status |
| Live UI — restored | used the same switch to return to the default | Switch grey/off; label **Manual mode**; red warning hidden again; no real quota failure was triggered |
| Existing tests | previous v1.1.0 | 25 passed; GitHub Actions Linux Node 22 and Node 24 succeeded (historical baseline) |

Live screenshots of the card were captured locally at `work/ui-verification/auto-mode-on.webp` and `auto-mode-off.webp`; they are not shipped in the npm payload. The live app locale was English, so the Chinese strings were verified in source and locale dictionaries, not on-screen. The final v1.2.0 GitHub Actions result is recorded in the v1.2.0 release notes after push (not guessed here).

## v1.2.0 behavior verified in code/tests

- Auto-mode contract: `AutoResume` has a per-DSH-session `enabled` switch, states `off/armed/waiting/sending/sent/failed`, and a timer delay equal to **18,060,000 ms** from the failure observation. Repeat observation of the same failure does not reschedule. Turning off cancels the timer; turning back on with a remembered failure re-arms it.
- Only an explicit `POST .../auto` with `session_id` and boolean `enabled` changes the state. `snapshot.auto_mode` drives the UI switch and label. The switch is rendered in the card footer after the quota gauge and existing dock hint; auto mode defaults off.
- Automatic dispatch runs `manager.autoContinue(key)` at the due time. It requires the bound thread/cwd, refuses DSH home and `allowedCwdRoots` outsiders, reads only a safe regular `.codex-handoff/CONTINUE.md` (≤48,000 bytes), and otherwise builds a generic continuation prompt. It calls `manager.ask` with the same bound thread and cwd; it never creates a new DSH session or switches proxy.
- A failed auto attempt goes to `failed` with a visible error and does not self-loop. Toggling off/on is an explicit user retry. A completed normal turn calls `markSuccess`, which cancels any pending timer and clears the remembered failure. Idle recycling is paused while an auto timer waits; Host disposal clears timers and memory-only authorization.
- Bundling: root `index.js` imports the vendored Advisor and calls its exported `apply` with `rawConfig.advisor`; `advisor:false` skips it and top-level `enabled:false` disables both. Root `client.js` uses module id `dsh-codex-quota-handoff` (required by DSH) and keeps the Advisor slot/endpoints. Root `package.json` declares `dsh.client` web/immediate plus `./client` export. `vendor/dsh-codex-advisor/PROVENANCE.md` records source commit `09f907a` and the single id change.
- Documentation and reminder wording now tell the user the default is manual, describe the auto-mode timing/boundaries, and no longer claim that no send is ever possible. Local state migration preserved the pre-existing Advisor settings rather than resetting them; no credential/token was copied or logged.

## Not executed / limits

- **No real Codex quota-exhaustion turn or real 5-hour 01-minute wait** was run. Codex remained unused per the user's earlier network/IP-risk decision. The due-time send path was tested with the fake Codex app-server and an injected clock; the UI switch was toggled only to inspect the warning and then returned to manual. Real provider recovery, proxy stability, and actual same-thread continuation remain unverified.
- No real DSH local file-writing chain (`PROGRESS.md`/`CONTINUE.md`) was exercised; the message builder read tests use a temporary workspace.
- The live UI was in English. The Chinese labels/warning were checked by source assertion and locale string, not in a Chinese-locale live render.
- A real browser console error sweep / light-vs-dark theme comparison was not run. The check covers the live installed card and its actual DOM text/styles plus the plugin's Client tests. Billing/quota effects of an automatic send cannot be measured without consuming the user's Codex quota.
- Quota listener diagnostics still report `automaticSend: false`: that field means the passive quota listener itself does not send. The separate auto-mode state is in `snapshot.auto_mode` on the embedded Advisor card and is per DSH session.
