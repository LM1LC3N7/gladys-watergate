# TODO — Watergate Sonic v1

Handoff document: what is done, what was decided, what comes next. Keep it
up to date at the end of every milestone.

## Working method

- One milestone at a time, one commit per milestone, tests green before moving on.
- After each milestone: `gi ci` (Prettier, ESLint, Node 22 and 24, Docker,
  store validator), `npm run audit`, the mutants (`node scripts/mutants.mjs`,
  one at a time), then update README, `docs/en.md`, `docs/fr.md`,
  `CHANGELOG.md` and this file.
- No forum post from a module session; the `gladys-assistant-integration`
  topic is added at the first real release only.

## Status

- [x] **Milestone 1 — core** (2026-12-02, lot 26): up to 4 Sonics read over
      the local HTTP API (one request at a time each, bounded, abortable),
      identified by serial number, in the Discovery tab; valve, flow,
      pressure, temperature, meter, current use, power, auto shut-off
      settings and report; the shutoff (never held back, kept until seen
      closed) and the turn-on behind an option; the status and the test
      button; docs en/fr, cover. Tested against fake Sonics built from the
      official OpenAPI description (virtual clock) and a real local HTTP
      server (gladys-testkit, real clock).
- [ ] **Milestone 2 — real Sonic**: run against a real Sonic with the Local
      API licence (see "To check"), turn its answers (anonymized) into
      fixtures.
- [ ] **Milestone 3 — more**: the webhook (instant events), if Gladys can
      expose an endpoint to the container; battery voltage, Wi-Fi signal.

## Decisions

- Cover: official logo taken from the header of https://docs.watergate.ai/ (https://docs.watergate.ai/img/logo.png, read 2026-12-09; main site blocked, not bypassed; no readable brand rule forbidding it). Footer says only "Watergate" (no legal owner): mention keeps "their respective owner".

- **Reference**: the official OpenAPI description "Sonic local API" 2026.1.0
  (`docs.watergate.ai/openapi/local.openapi.yaml`, HTTP 200 on 2026-12-02),
  its Postman collection (base URL `http://<ip>`, port 80, no
  authentication). No licence is stated on the description: only the
  interface facts are used (routes, fields, media types), nothing copied
  (THIRD_PARTY_NOTICES.md). Watergate's Python library has no readable
  licence: not read (brief of lot 26). No npm client exists. Runtime
  dependency: the SDK only (`node:http`).
- **Paid licence**: the Local API is sold by Watergate (99 £ at the time of
  the proposal); said first in the manifest (section text starts "Paid
  licence"), the docs (first block), README; a 404 on `/api/sonic/` is shown
  as "the local API does not answer (is the Local API licence active?)".
  The name is "Watergate Sonic (unofficial)".
- **Versions**: 0.1.0 set by hand (package.json, lock, manifest,
  `docker_image`). SDK `^0.16.1` (latest on npm, 2026-12-02). Manifest:
  `gladys_version: ">=5.1.0"`, no `countries` (sold in Europe and the UK),
  categories `security` (leak valve) and `energy` (water meter), no
  `keywords`.
- **Identity**: `watergate:<serialNumber>` from `GET /api/sonic/` (letters,
  digits, `-`, `_`; anything else: identity unreadable, nothing published,
  said in the status). Another serial at an address is another device (the
  old one keeps its states); the same serial at two addresses: the second is
  ignored. The address is a device param (used by a shutoff before the first
  read).
- **Reads**: `GET /api/sonic/` (Accept v3, v2, v1), then telemetry, power,
  auto-shut-off, report, each in its own turn; a secondary route failing
  never blocks the state. Default 30 s (10-600 s), the next read scheduled
  after the end of the previous one. 5xx: paused 60 s doubled to 1 h (never
  the shutoff). Answers 16 KB at most, 5 s at most; `agent: false` and
  `Connection: close` (one connection per request, never a pipeline). The
  test button and Scan never read sooner than the interval. The first read
  after a (re)start is immediate (local device without quota: no attempt
  time kept in /data, unlike the cloud modules).
- **Units**: flow ml/min -> m³/h (`water-valve/flow`), pressure mbar
  (`milli-bar`), °C, meter in litres (positive meter of v2/v3, the
  differential one of v1), event volume ml -> L, thresholds L and minutes.
- **Water meter**: never published lower than the highest published (floor
  per serial in /data, written at the first value, then at most every
  10 min and at shutdown); a lower value is held and said in the status; not
  published while /data is unread. A reset of the Sonic would hold it until
  it passes the old value again (to check on a real one).
- **"Water cut by the auto shut-off"** (`leak-sensor` binary): 1 while
  `/auto-shut-off/report` answers a report and the valve is closed or
  closing; 0 on 204 or a valve open/opening; unknown otherwise. When the
  Sonic clears the report is to check.
- **Shutoff** (protective, gladys-drop rule, Louis 2026-11-25): no option,
  no read before it, no pause, no configuration needed (address from where
  the serial was last read, else /data, else the `address` param of the
  Gladys device; none: kept, in /data too by its serial alone, and sent when
  the Sonic is first read). Request
  priority over everything: cuts a read in flight on its Sonic (socket
  closed, 300 ms at most, before its own connection), waits for a valve
  change already on the wire (2.5 s at most); Gladys answered by 3.5 s
  anyway. Kept in memory and /data (`stops`, 8 at most, a future date taken
  as now) until a read of the same serial made after it left shows
  `closed`: read back every 0.7 s until the answer, then 20 s after each
  send; not closed (or unreadable): sent again, 3 times, then every 10 min
  (held). Given up 24 h after its first send that may have left (2xx, 4xx,
  timeout, 5xx; not a refused connection), on the monotonic clock of this
  process (a restart starts again: harmless), or when the device is deleted
  in Gladys (the way out of a held one). The periodic reads never confirm
  nor contradict it (only its own reads). A save of /data never delays it;
  /data unreadable: never written over. The price (as gladys-drop r4): a
  turn-on made in the Watergate app while the Sonic could not be read after
  the shutoff is closed again once the Sonic answers; said in the docs.
- **Turn-on** (`allow_water_open`, off): option at the click and right
  before the request (synchronous with it); refused while a shutoff of the
  serial is kept (no "a turn-on lets the shutoff go": nothing to clean in
  /data before an opening, no save to guard); refused when the Sonic was
  never read, its reads paused, /data not read yet or unreadable (a shutoff
  kept there would be unknown; review r1), the fresh read (made after the click,
  within 2 s of it) fails, shows another serial, or a valve neither closed
  nor open; open/opening answered "already open"; a shutoff clicked since
  cancels it (its read is cut, `stopSeq` checked before the request). The
  stop sequence check and "shutoff kept" overlap (both refuse); kept both.
  Confirmed only by a later read showing `open`; followed 5 s and 20 s after
  in the status. One turn-on at a time per Sonic.
- **Not used**: webhook, buzzer, network change, reboot, auto shut-off
  changes (read only in v1, as the proposal says).
- **Mutants**: 41 in `scripts/mutants.json` (see "Checks").
- Official logo (rule of Louis 2026-12-05): none. https://watergate.ai answers 403 (Cloudflare block page), so its terms and brand rules are unreadable and not bypassed; https://docs.watergate.ai (readable, header logo, "Copyright © 2026 Watergate") has no legal page, no brand rules and no legal entity. Without readable rules: no logo (to revisit if Louis accepts the logo of the docs site), notice says "their respective owner".

## Checks (milestone 1)

- `gi ci` green (Prettier, ESLint, Node 24 and 22, Docker amd64, store
  validator); `npm audit --omit=dev`: 0 (a high on `ws` of the SDK fixed by
  `npm audit fix` in the lock).
- Suite 20/20 in `node:22-alpine` (3 GB): 99 pass, 1 skipped (the units test
  needs the Gladys clone).
- Mutants: 41, all killed but #34 (a read starting in the microtask gap
  between its turn and its request while a shutoff queues: not reachable
  from a test; kept as defence, the shutoff's `abortRead` covers the read
  once started). #34 also doubles the priority sort of `acquire`: with the
  sort removed, it is what still cuts a read passed before a shutoff; the
  sort itself is tested directly (mutant #39).
- Review r1 fixed: turn-on refused while /data is not read (#35), a slow
  /data never delays the shutoff (#36), `stopSeq` (#37), 24 h after a 4xx
  or no answer (#38), queue order (#39), a shutoff without address kept
  across a restart (#40); unused `stopWindow` removed.
- Not run: `gi install` (the sandbox Gladys API was down on 2026-12-02); no
  real Sonic.

## To check on a real Sonic

- The media types the firmware answers (`application/json` or the vendor ones).
- When `/auto-shut-off/report` returns 204 again.
- Whether the meter of `GET /api/sonic/` can go down; v1 firmwares (differential meter).
- How long the valve takes to move (the read-backs assume a few seconds).
- How many simultaneous connections the Sonic accepts (one used at a time here).
