# Bundled dsh-codex-advisor — provenance

This directory is a vendored runtime snapshot of the fork
[`chunbo824-tech/dsh-codex-advisor`](https://github.com/chunbo824-tech/dsh-codex-advisor),
version **0.15.0** (the `package.json` here is the fork's package metadata).

- Source commit: `9b800f6b54ffb9e148c3bb0271435199c5837214` (`security: bind auto resume workspace and require host route admission`)
- Parent: `f624162` (v0.14 contract gate + cleaned legacy docs), based on upstream main `4a46f0a` / upstream `0.11.17` (`b67fa1a`).
- Copied runtime: `index.js`, `lib/`, `locale/`, `package.json`, `LICENSE`, `README.md`, `docs/`, `cordis.patch.yml`, `icon.svg`.
- The owning quota package's root `client.js` is a copy of the fork's `client.js` at the same commit with **one** change: the DSH module-loader id is `dsh-codex-quota-handoff` rather than `dsh-codex-advisor`. DSH requires a client module id to equal its owning package name. Slot ids, locale namespace, UI behavior and HTTP endpoints (`plugins/dsh-codex-advisor/...`) are unchanged.
- The outer `index.js` calls the exported `apply` from this copy as part of the same single bundle; `advisor: false` skips it. This file is attribution/provenance and is not executed.

The fork and its upstream are MIT licensed; see `LICENSE` in this directory and the original author credit in `README.md`.

To refresh this snapshot, copy the same runtime files from a tested fork commit and repeat the module-id change in the root `client.js`. Keep the fork's per-call `cwd`/`allowedCwdRoots` and automatic-resume changes intact.
