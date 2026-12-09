# gladys-watergate

[Gladys Assistant](https://gladysassistant.com) external integration for the
**Watergate Sonic** leak protection valve, over its **local HTTP API**.

> **Paid licence.** The local API of the Sonic is a licence sold by Watergate
> ("Local API"); without it the Sonic does not answer. This integration is
> free.
>
> Watergate and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with Watergate, nor endorsed or sponsored by it.

- Valve state, flow (m³/h), pressure (mbar), water temperature, water meter
  (litres, never published lower), volume of the current use, power supply,
  auto shut-off settings (read only) and auto shut-off reports.
- **Shut the water off**: a button, never behind an option, never a switch;
  kept and sent again until a read shows the valve closed, given up 24 h
  after its first send.
- **Turn the water on**: a button behind an option off by default, decided on
  a read made after the click.
- Up to 4 Sonics, read every 30 s by default; nothing secret configured.

Never tested with a real device: written from the official OpenAPI
description ("Sonic local API" 2026.1.0) and tested against fake Sonics built
from it.

User guide: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test               # node --test --test-timeout=60000
npm run lint
npm run format:check
node scripts/mutants.mjs   # the mutants of the guards, one at a time
```

See `CLAUDE.md` (rules), `TODO.md` (decisions) and `CHANGELOG.md`.

## License

Apache-2.0, see `LICENSE` and `THIRD_PARTY_NOTICES.md`.
