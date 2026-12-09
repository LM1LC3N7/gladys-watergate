# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).

## Sonic local API (Watergate)

The requests of `src/sonic.js` and `src/constants.js` follow the official
OpenAPI description of the Sonic local API published by Watergate ("Sonic
local API", version 2026.1.0, `https://docs.watergate.ai/openapi/local.openapi.yaml`,
read on 2026-12-02): the routes (`/api/sonic/`, `/api/sonic/valve`,
`/api/sonic/telemetry`, `/api/sonic/power`, `/api/sonic/auto-shut-off`,
`/api/sonic/auto-shut-off/report`), the field names, units and media types
(`application/vnd.wtg.local.*`). These are facts of the interface the device
exposes; no text, code nor example of the description is copied, and no
Watergate software (its Python library included) was read or is shipped. The
description states no licence. Using the local API requires the "Local API"
licence sold by Watergate. Watergate and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with Watergate, nor endorsed or sponsored by it.

## gladys-testkit

`test/kit/` holds files of **gladys-testkit** (the clocks at commit `f8f5301`,
the test certificates at commit `b224c57`, the fake HTTP server at commit
`c11162a`), Apache License 2.0, used by the tests only (not in the image).
