# Bundled dsh-codex-advisor — provenance

This directory is a vendored runtime snapshot of the fork
[`chunbo824-tech/dsh-codex-advisor`](https://github.com/chunbo824-tech/dsh-codex-advisor),
version **0.14.0** (the `package.json` here is the fork's package metadata).

- Source commit: `7279f5748526b8e0a37a59010affc628c09e51e6` (`feat: require validated three-file handoff contract before auto resume`)
- Parent: `5501a89` (file-gated new-thread auto resume v0.13.0), based on upstream main `4a46f0a` / upstream `0.11.17` (`b67fa1a`).
- Copied runtime: `index.js`, `lib/`, `locale/`, `package.json`, `LICENSE`, `README.md`, `docs/`, `cordis.patch.yml`, `icon.svg`.
- The owning quota package's root `client.js` is a copy of the fork's `client.js` at the same commit with **one** change: the DSH module-loader id is `dsh-codex-quota-handoff` rather than `dsh-codex-advisor`. DSH requires a client module id to equal its owning package name. Slot ids, locale namespace, UI behavior and HTTP endpoints (`plugins/dsh-codex-advisor/...`) are unchanged.
- The outer `index.js` calls the exported `apply` from this copy as part of the same single bundle; `advisor: false` skips it. This file is attribution/provenance and is not executed.

The fork and its upstream are MIT licensed; see `LICENSE` in this directory and the original author credit in `README.md`.

To refresh this snapshot, copy the same runtime files from a tested fork commit and repeat the module-id change in the root `client.js`. Keep the fork's per-call `cwd`/`allowedCwdRoots` and automatic-resume changes intact.
