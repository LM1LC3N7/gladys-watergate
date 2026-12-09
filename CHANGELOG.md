# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.3] - 2026-12-09

### Changed

- Cover: the official logo of Watergate (with its trademark notice)

## [0.1.2] - 2026-12-09

### Changed

- Trademark notice for Watergate (docs only, no logo on the cover)

## [0.1.1] - 2026-12-02

### Added

- Watergate Sonic over its local HTTP API (paid "Local API" licence from
  Watergate), no cloud: up to 4 Sonics by address, identified by their serial
  number, added from the Discovery tab.
- Valve state, water flowing, flow (m³/h), pressure (mbar), water
  temperature (°C), water meter (litres, never published lower), volume of the
  current use, on batteries, auto shut-off on, its thresholds (read only), and
  "water cut by the auto shut-off".
- Shutting the water off, always allowed (no option, never a switch): cuts a
  read in flight, cancels a waiting turn-on, kept in /data until a read made
  after it shows the valve closed, sent again 3 times 20 s apart then every
  10 min, after a restart before the configuration is read; given up 24 h
  after its first send or when the device is deleted.
- Turning the water on behind an option off by default, checked at the click
  and right before the request, decided on a read made after the click;
  refused while /data (where shutoffs are kept) is not read.
- Reads bounded in size and time, one request at a time per Sonic, 5xx
  pauses (60 s to 1 h), documentation in English and French.

[Unreleased]: https://github.com/LM1LC3N7/gladys-watergate/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/LM1LC3N7/gladys-watergate/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-watergate/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-watergate/releases/tag/v0.1.1
