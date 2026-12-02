// -----------------------------------------------------------------------------
// The pure parts: configuration, the readers of the Sonic answers (strict:
// unknown never 0), the devices (never a switch, the core's rules), /data.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { normalizeConfig, parseAddress, parseAddresses, parseInterval } from '../src/config.js';
import { FEATURES as F, TIMINGS } from '../src/constants.js';
import {
  DEFINITIONS,
  FEATURE_ORDER,
  buildDevice,
  parseExternalId,
  statesOf,
} from '../src/devices.js';
import {
  mlPerMinToCubicMetersPerHour,
  parseAutoShutOff,
  parsePower,
  parseReport,
  parseState,
  parseTelemetry,
  parseValve,
} from '../src/sonic.js';
import { normalizeMemory, serializeMemory } from '../src/store.js';
import { deviceState, fakeSonic } from './helpers/app.js';

test('addresses: IP, host name, port; never any, broadcast, multicast, a path or credentials', () => {
  assert.deepEqual(parseAddress('192.168.1.30'), {
    host: '192.168.1.30',
    port: 80,
    label: '192.168.1.30',
  });
  assert.deepEqual(parseAddress('http://sonic.lan:8080'), {
    host: 'sonic.lan',
    port: 8080,
    label: 'sonic.lan:8080',
  });
  for (const bad of [
    '',
    '0.0.0.0',
    '255.255.255.255',
    '224.0.0.1',
    '192.168.1.300',
    'https://192.168.1.30',
    'http://u:p@192.168.1.30',
    '192.168.1.30/api',
    '192.168.1.30?x=1',
    'a b',
    'sonic\r\n.lan',
    '[::]',
    '[ff02::1]',
    '..',
  ]) {
    assert.ok(parseAddress(bad).error, bad);
  }
  assert.equal(parseAddresses('192.168.1.30, 192.168.1.31;192.168.1.30').targets.length, 2);
  assert.equal(
    parseAddresses('1.1.1.1,1.1.1.2,1.1.1.3,1.1.1.4,1.1.1.5').error,
    'addresses:too-many',
  );
});

test('configuration: defaults, the option strictly true, interval bounded', () => {
  const c = normalizeConfig({ addresses: '192.168.1.30' });
  assert.equal(c.problem, undefined);
  assert.equal(c.allowWaterOpen, false);
  assert.equal(c.interval, TIMINGS.pollDefault);
  assert.equal(c.language, 'fr');
  assert.equal(normalizeConfig({ addresses: 'x', allow_water_open: 'yes' }).allowWaterOpen, false);
  assert.equal(normalizeConfig({ addresses: 'x', allow_water_open: 'true' }).allowWaterOpen, true);
  assert.equal(parseInterval(1), TIMINGS.pollMin);
  assert.equal(parseInterval(100000), TIMINGS.pollMax);
  assert.equal(parseInterval('45'), 45_000);
  assert.equal(parseInterval(''), TIMINGS.pollDefault);
  assert.equal(parseInterval(12.5), TIMINGS.pollDefault);
  assert.equal(normalizeConfig({}).problem, 'addresses:empty');
});

test('device state v1, v2, v3: identity, valve, meter; anything else unknown', () => {
  const v3 = parseState(deviceState(fakeSonic()));
  assert.deepEqual(v3, {
    serial: 'abcdef1234567890',
    firmware: '2024.1.0',
    valve: 'open',
    flowing: 1,
    meter: 567820,
  });
  const v1 = parseState({
    valveState: 'closed',
    serialNumber: 'x1',
    waterMeter: { volume: 12, duration: 3 },
  });
  assert.equal(v1.meter, 12);
  assert.equal(v1.valve, 'closed');
  assert.equal(
    parseState({ serialNumber: 'x1', valveState: 'half', waterMeter: { volume: -1 } }).valve,
    undefined,
  );
  assert.equal(
    parseState({ serialNumber: 'x1', waterMeter: { positive: { volume: 1.5 } } }).meter,
    undefined,
  );
  assert.equal(parseState({ serialNumber: '../x', valveState: 'open' }).serial, undefined);
  assert.equal(parseState({ serialNumber: 'a:b', valveState: 'open' }).serial, undefined);
  assert.equal(parseState({ foo: 1 }), undefined);
  assert.equal(parseState('open'), undefined);
  assert.equal(
    parseState(JSON.parse('{"__proto__":{"serialNumber":"x"},"valveState":"open"}')).serial,
    undefined,
  );
  assert.equal(parseValve({ state: 'closing' }), 'closing');
  assert.equal(parseValve({ state: 'close' }), undefined);
});

test('telemetry: units, errors exclude a value, no event only when the flow is known 0', () => {
  assert.deepEqual(parseTelemetry(fakeSonic().telemetry), {
    flow: 6800,
    pressure: 2320,
    temperature: 14.5,
    eventVolume: 16000,
  });
  assert.equal(mlPerMinToCubicMetersPerHour(6800), 0.408);
  assert.equal(mlPerMinToCubicMetersPerHour(1), 0.0001);
  const err = parseTelemetry({ flow: 100, pressure: 2000, errors: ['flow', 'pressure'] });
  assert.equal(err.flow, undefined);
  assert.equal(err.pressure, undefined);
  assert.equal(err.eventVolume, undefined, 'flow unknown: event unknown, never 0');
  assert.equal(parseTelemetry({ flow: 0 }).eventVolume, 0);
  assert.equal(parseTelemetry({ flow: '0' }).flow, undefined);
  assert.equal(parseTelemetry({ flow: null }).flow, undefined);
  assert.equal(parseTelemetry({ temperature: 'cold' }).temperature, undefined);
  assert.equal(parseTelemetry({ pressure: 99_999_999 }).pressure, undefined);
});

test('power, auto shut-off, report', () => {
  assert.deepEqual(parsePower({ battery: true, external: false }), { onBattery: 1 });
  assert.deepEqual(parsePower({ battery: true, external: true }), { onBattery: 0 });
  assert.deepEqual(parsePower({}), { onBattery: undefined });
  assert.deepEqual(parseAutoShutOff(204), {
    enabled: undefined,
    volume: undefined,
    duration: undefined,
  });
  assert.deepEqual(
    parseAutoShutOff(200, { enabled: false, volumeThreshold: 10, durationThreshold: 60 }),
    {
      enabled: 0,
      volume: undefined,
      duration: 60,
    },
  );
  assert.deepEqual(parseReport(204), { present: false });
  assert.equal(parseReport(200, { type: 'OTHER' }), undefined);
  assert.equal(parseReport(200, { type: 'DURATION_THRESHOLD', timestamp: 5 }).present, true);
});

test('devices: never a switch nor a commandable binary; units of the core; ids frozen', () => {
  const gladys = createFakeGladys({ selector: 'watergate' });
  const device = buildDevice(gladys, { serial: 'abc123' }, 'en');
  assert.equal(device.external_id, 'ext:watergate:watergate:abc123');
  assert.deepEqual(
    device.features.map((f) => f.external_id.split(':').pop()),
    FEATURE_ORDER,
  );
  for (const f of device.features) {
    assert.notEqual(f.category, 'switch');
    assert.ok(!(f.type === 'binary' && !f.read_only), f.external_id);
  }
  const buttons = device.features.filter((f) => f.category === 'button');
  assert.deepEqual(
    buttons.map((f) => f.type),
    ['push', 'push'],
  );
  assert.deepEqual(parseExternalId('ext:watergate:watergate:abc123:water-close'), {
    serial: 'abc123',
    key: F.WATER_CLOSE,
  });
  assert.equal(parseExternalId('ext:watergate:watergate:abc123:nope'), undefined);
  assert.equal(parseExternalId('ext:watergate:watergate:a.b'), undefined);
  // An unknown value is never published as 0.
  const states = statesOf(
    gladys,
    'abc123',
    new Map([
      ['valve', undefined],
      ['flow', 0],
    ]),
    new Set(['valve', 'flow']),
  );
  assert.deepEqual(
    states.map((s) => s.state),
    [0],
  );
});

test('units: only those the core lists for the category', (t) => {
  const core = `${process.env.HOME}/code/Gladys/server/utils/constants.js`;
  if (!existsSync(core)) {
    t.skip('no Gladys clone');
    return;
  }
  const { DEVICE_FEATURE_UNITS_BY_CATEGORY: units } = createRequire(import.meta.url)(core);
  for (const [key, def] of Object.entries(DEFINITIONS)) {
    if (def.unit) assert.ok(units[def.category]?.includes(def.unit), `${key}: ${def.unit}`);
  }
});

test('supported_options: none published (no select), the core rule holds vacuously', () => {
  const gladys = createFakeGladys({ selector: 'watergate' });
  const device = buildDevice(gladys, { serial: 'abc123' }, 'fr');
  for (const f of device.features) {
    for (const option of f.supported_options ?? []) {
      assert.equal(typeof option.label, 'string');
      assert.equal(option.label.trim(), option.label);
      assert.ok(option.label.length > 0);
    }
  }
});

test('/data: strict, future date taken as now, bad entries dropped, no prototype pollution', () => {
  const now = 1_700_000_000_000;
  const memory = normalizeMemory(
    JSON.parse(
      JSON.stringify({
        stops: [
          { serial: 'abc', host: '192.168.1.30', port: 80, name: 'A\u0007', at: now + 1e9 },
          { serial: 'abc', host: '192.168.1.30', port: 80, name: 'dup', at: 1 },
          { serial: '../x', host: '192.168.1.30', port: 80 },
          { serial: 'def', host: '0.0.0.0', port: 80 },
          { serial: 'ghi', host: '192.168.1.31', port: 70000 },
        ],
        meters: { abc: 12, 'b:c': 3, def: -1 },
      }),
    ),
    now,
  );
  // A bad address is never used, but the shutoff is kept by its serial (sent once heard).
  assert.deepEqual(
    memory.stops.map((s) => [s.serial, s.host, s.port]),
    [
      ['abc', '192.168.1.30', 80],
      ['def', undefined, undefined],
      ['ghi', undefined, undefined],
    ],
  );
  assert.equal(memory.stops[0].at, now);
  assert.equal(memory.stops[0].name, 'A ');
  assert.deepEqual(memory.meters, { abc: 12 });
  const polluted = normalizeMemory(JSON.parse('{"__proto__":{"stops":[{"serial":"x"}]}}'));
  assert.deepEqual(polluted, { stops: [], meters: {} });
  assert.deepEqual(serializeMemory({ stops: [], meters: {} }), {});
  assert.equal(normalizeMemory('nope').stops.length, 0);
});
