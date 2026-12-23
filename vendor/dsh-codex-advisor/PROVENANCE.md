# Bundled dsh-codex-advisor — provenance

This directory is a vendored runtime snapshot of the fork
[`chunbo824-tech/dsh-codex-advisor`](https://github.com/chunbo824-tech/dsh-codex-advisor),
version **0.15.0** (the `package.json` here is the fork's package metadata).

- Source commit: `9b800f6b54ffb9e148c3bb0271435199c5837214` (`security: bind auto resume workspace and require host route admission`)
- Parent: `f624162` (v0.14 contract gate + cleaned legacy docs), based on upstream main `4a46f0a` / upstream `0.11.17` (`b67fa1a`).
- Copied runtime: `index.js`, `lib/`, `locale/`, `package.json`, `LICENSE`, `README.md`, `docs/`, `cordis.patch.yml`, `icon.svg`.
- The root `client.js` is based on the same commit with the module-loader id set to `dsh-codex-quota-handoff` and the automatic handoff copy updated for DART recovery in quota 1.6.0. Slot ids, locale namespace, and HTTP endpoints (`plugins/dsh-codex-advisor/...`) follow the fork.
- Quota 1.6.0 passes a DART recovery reader into the vendored manager for automatic handoff checks and wake. The fork's standalone entry retains its file-contract path when no reader is provided.
- The outer `index.js` calls the exported `apply` from this copy as part of the same single bundle; `advisor: false` skips it. This file is attribution/provenance and is not executed.

The fork and its upstream are MIT licensed; see `LICENSE` in this directory and the original author credit in `README.md`.

To refresh this snapshot, copy the same runtime files from a tested fork commit and repeat the module-id change in the root `client.js`. Keep the fork's per-call `cwd`/`allowedCwdRoots` and automatic-resume changes intact.
