# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency, and to the Watergate Sonics of the user over
their local HTTP API (`node:http`). It started from the official JavaScript
template.

This repository: **Watergate Sonic** leak protection valves, read from the
official OpenAPI description of the Sonic local API (2026.1.0). The local API
is a **paid licence sold by Watergate**: say it first in every user-facing
text. Never read nor port Watergate's Python library (no readable licence).
Decisions and open questions live in `TODO.md`.

**Valve safety is not negotiable**: shutting the water off is the stop of
this module and is never held back (no option, no read before it, no pause,
no configuration, no `/data` wait); it cuts a read in flight to its Sonic,
cancels a waiting turn-on, and is kept in memory and in `/data` until a read
of the same Sonic made after it left shows the valve closed; sent again 20 s
after each send (3 times, then every 10 min), after a restart before the
configuration is read; given up 24 h after its first send that may have left
(monotonic clock) or when the device is deleted. Turning the water on
(`allow_water_open`) stays off by default, is checked at the click and again
right before the request, refused while a shutoff of the Sonic is kept, and
decided on a read made after the click; never a `switch` nor a commandable
binary. Keep the tests that prove it (`test/commands.test.js`).

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/commands.test.js        # one file
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
node scripts/mutants.mjs                  # the mutants of the guards (one at a time)
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only (src/handlers.js registers before connect())
src/handlers.js                   the SDK handlers -> WatergateApp (shared with the tests)
src/app.js                        WatergateApp: reads, request queue per Sonic, devices, commands, status
src/sonic.js                      the only network access (HTTP, bounded, abortable) + strict readers
src/devices.js                    a Sonic -> its Gladys device and states (pure)
src/publisher.js                  states to Gladys within 300/min, nothing older than 2 min
src/store.js                      /data/watergate-state.json (shutoffs kept, water meter floors)
src/config.js                     DEFAULT_CONFIG (mirrors the manifest) + normalization
src/constants.js, src/i18n.js     routes, media types, keys, timings, limits; en/fr texts
gladys-assistant-integration.json manifest: name, config_schema, actions
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, SDK fake Gladys + fake Sonics (test/helpers), real HTTP (test/kit)
scripts/mutants.mjs, mutants.json the mutants of the guards (run one at a time, not in the CI)
.github/scripts/release.mjs       release helpers (manifest bump, changelog), tested in test/
```

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the README's hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network, and pass on Node 22 and 24.
- **Encoding.** Text files are UTF-8 without BOM; `test/manifest.test.js`
  refuses mojibake and a BOM. Write files with an editor, never with
  PowerShell's `Set-Content`/`Out-File` defaults.
