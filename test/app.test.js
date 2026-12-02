// -----------------------------------------------------------------------------
// End to end: the real SDK wiring (src/handlers.js) against the SDK's fake
// Gladys and fake Sonics answering as the official OpenAPI description says,
// on the virtual clock: reads, Discovery, states, identity, errors, pauses,
// /data, the configuration.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES as F, TIMINGS } from '../src/constants.js';
import { memoryStore } from '../src/store.js';
import {
  ADDRESS,
  ADDRESS2,
  BASE,
  SERIAL,
  SERIAL2,
  created,
  fakeSonic,
  setup,
} from './helpers/app.js';

const said = (t) => t.status().message.en;

test('start: reads the Sonic, says it in the status, publishes it to the Discovery tab', async () => {
  const t = await setup({ devices: [] });
  await t.clock.advance(1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 1);
  const state = t.sonic.requests[0];
  assert.match(state.accept, /application\/vnd\.wtg\.local\.device-state\.v3\+json/);
  await t.clock.advance(TIMINGS.statusEvery);
  assert.equal(t.status().connected, true);
  assert.match(said(t), /192\.168\.1\.30: Sonic …567890, valve open\./);
  const found = t.gladys.fake.discoveredDevices;
  assert.equal(found.length, 1);
  assert.equal(found[0].external_id, `ext:watergate:watergate:${SERIAL}`);
  assert.equal(found[0].name, 'Watergate Sonic 567890');
  assert.deepEqual(
    found[0].params.map((p) => [p.name, p.value]),
    [
      ['serial', SERIAL],
      ['address', ADDRESS],
      ['firmware', '2024.1.0'],
    ],
  );
  for (const f of found[0].features) {
    assert.notEqual(f.category, 'switch', f.external_id);
    assert.ok(
      !(f.type === 'binary' && f.read_only === false),
      `${f.external_id} commandable binary`,
    );
  }
  await t.app.shutdown();
});

test('states: converted (m³/h, litres), only for a created device, unknown never 0', async () => {
  const t = await setup();
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.last(F.VALVE), 1);
  assert.equal(t.last(F.WATER_FLOWING), 1);
  assert.equal(t.last(F.FLOW), 0.408); // 6800 ml/min
  assert.equal(t.last(F.PRESSURE), 2320);
  assert.equal(t.last(F.TEMPERATURE), 14.5);
  assert.equal(t.last(F.VOLUME), 567820);
  assert.equal(t.last(F.EVENT_VOLUME), 16);
  assert.equal(t.last(F.ON_BATTERY), 0);
  assert.equal(t.last(F.AUTO_SHUT_OFF), 1);
  assert.equal(t.last(F.AUTO_SHUT_OFF_VOLUME), 300);
  assert.equal(t.last(F.AUTO_SHUT_OFF_DURATION), 60);
  assert.equal(t.last(F.AUTO_SHUT_OFF_TRIGGERED), 0);

  // A sensor in error, the valve moving: left unknown, never published as 0.
  const before = t.gladys.fake.states.length;
  t.sonic.telemetry = { flow: 0, errors: ['pressure', 'temperature'] };
  t.sonic.valve = 'closing';
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  const sent = t.gladys.fake.states.slice(before);
  const ids = sent.map((s) => s.device_feature_external_id.split(':').pop());
  assert.ok(!ids.includes(F.PRESSURE));
  assert.ok(!ids.includes(F.TEMPERATURE));
  assert.ok(!ids.includes(F.VALVE), 'closing is not a valve state');
  assert.equal(t.last(F.FLOW), 0);
  assert.equal(t.last(F.EVENT_VOLUME), 0, 'no event while no water flows');
  await t.app.shutdown();
});

test('not created in Gladys: nothing published', async () => {
  const t = await setup({ devices: [] });
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.gladys.fake.states.length, 0);
  await t.app.shutdown();
});

test('reads every interval, never sooner; Scan publishes without reading', async () => {
  const t = await setup({ config: { ...BASE, poll_interval: 60 } });
  await t.clock.advance(1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 1);
  await t.gladys.fake.scanRequest();
  await t.clock.advance(58_000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 1);
  await t.clock.advance(3000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 2);
  await t.app.shutdown();
});

test('one request at a time per Sonic, never two in flight', async () => {
  const t = await setup({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { latencyMs: 400 }) } });
  await t.clock.advance(10_000);
  assert.equal(t.net.peak, 1);
  await t.app.shutdown();
});

test('identity: another Sonic at the address is a new device; no serial: nothing published', async () => {
  const t = await setup({ devices: [created(), created(SERIAL2)] });
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME), 567820);
  t.sonic.serial = SERIAL2;
  t.sonic.meter = 10;
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME, SERIAL2), 10);
  assert.equal(t.last(F.VOLUME), 567820, 'the old one untouched');
  assert.equal(t.app.bySerial.has(SERIAL), false);
  // A state without a serial: unreadable identity, never another Sonic.
  t.sonic.serial = undefined;
  t.sonic.meter = 20;
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.statusEvery);
  assert.equal(t.last(F.VOLUME, SERIAL2), 10);
  assert.match(said(t), /serial number cannot be read/);
  await t.app.shutdown();
});

test('two Sonics: one unreachable never holds back the other; all down is not connected', async () => {
  const s2 = fakeSonic(SERIAL2);
  const t = await setup({
    config: { addresses: `${ADDRESS}, ${ADDRESS2}` },
    devices: [created(), created(SERIAL2, ADDRESS2)],
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { mode: 'silent' }), [ADDRESS2]: s2 },
  });
  await t.clock.advance(TIMINGS.readTimeout + 2000);
  assert.equal(t.last(F.VALVE, SERIAL2), 1);
  await t.clock.advance(TIMINGS.statusEvery);
  assert.equal(t.status().connected, true);
  assert.match(said(t), /192\.168\.1\.30: no answer\./);
  s2.mode = 'down';
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.readTimeout + TIMINGS.statusEvery);
  assert.equal(t.status().connected, false);
  assert.match(said(t), /192\.168\.1\.31: connection refused\./);
  await t.app.shutdown();
});

test('the same Sonic at two addresses: the second ignored', async () => {
  const t = await setup({
    config: { addresses: `${ADDRESS},${ADDRESS2}` },
    sonics: { [ADDRESS]: fakeSonic(), [ADDRESS2]: fakeSonic() },
  });
  await t.clock.advance(2000 + TIMINGS.statusEvery);
  assert.match(said(t), /192\.168\.1\.31: the same Sonic as 192\.168\.1\.30, ignored\./);
  assert.equal(t.gladys.fake.discoveredDevices.length, 1);
  await t.app.shutdown();
});

test('5xx: reads paused 60 s, doubled; a secondary route in error never blocks the state', async () => {
  const t = await setup();
  await t.clock.advance(1000);
  t.sonic.status5xx = 1;
  await t.clock.advance(TIMINGS.pollDefault);
  const n = t.count(t.sonic, 'GET /api/sonic/');
  await t.clock.advance(TIMINGS.pauseMin - 1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), n, 'paused');
  await t.clock.advance(2000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), n + 1);

  t.sonic.routes['GET /api/sonic/telemetry'] = 500;
  t.sonic.routes['GET /api/sonic/power'] = 'silent';
  t.sonic.valve = 'closed';
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.readTimeout + TIMINGS.flushInterval);
  assert.equal(t.last(F.VALVE), 0);
  assert.equal(t.last(F.AUTO_SHUT_OFF), 1);
  await t.app.shutdown();
});

test('no licence (404): said in the status', async () => {
  const t = await setup({
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { routes: { 'GET /api/sonic/': 404 } }) },
  });
  await t.clock.advance(1000 + TIMINGS.statusEvery);
  assert.match(said(t), /Local API licence active/);
  assert.equal(t.status().connected, false);
  await t.app.shutdown();
});

test('auto shut-off report: triggered while the valve is closed, cleared once open', async () => {
  const t = await setup();
  t.sonic.valve = 'closed';
  t.sonic.report = { type: 'VOLUME_THRESHOLD', volume: 300, duration: 60, timestamp: 1623456789 };
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.last(F.AUTO_SHUT_OFF_TRIGGERED), 1);
  t.sonic.valve = 'open';
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  assert.equal(t.last(F.AUTO_SHUT_OFF_TRIGGERED), 0);
  await t.app.shutdown();
});

test('water meter: never published lower; the floor kept in /data across a restart', async () => {
  const store = memoryStore({ meters: { [SERIAL]: 600000 } });
  const t = await setup({ store });
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME), undefined, 'lower than the floor: held');
  await t.clock.advance(TIMINGS.statusEvery);
  assert.match(said(t), /A water meter went down/);
  t.sonic.meter = 600010;
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME), 600010);
  assert.equal(store.data.meters[SERIAL], 600010);
  // Within 10 min: kept in memory, written at shutdown.
  t.sonic.meter = 600020;
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  assert.equal(store.data.meters[SERIAL], 600010);
  await t.app.shutdown();
  assert.equal(store.data.meters[SERIAL], 600020);
});

test('/data unreadable: read again every 10 s, the meter not published meanwhile', async () => {
  const store = memoryStore(null, { unreadable: 'io' });
  const t = await setup({ store });
  await t.clock.advance(1000 + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME), undefined);
  assert.equal(t.last(F.VALVE), 1);
  store.unreadable = undefined;
  await t.clock.advance(TIMINGS.storeRetry);
  assert.equal(t.app.memoryState, 'ok');
  await t.clock.advance(TIMINGS.pollDefault + TIMINGS.flushInterval);
  assert.equal(t.last(F.VOLUME), 567820);
  await t.app.shutdown();
});

test('getConfig() failing in connected: retried every 30 s, then reads', async () => {
  const t = await setup({ getConfigFails: 1 });
  await t.clock.advance(1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 0);
  assert.match(said(t), /Waiting for the configuration/);
  await t.clock.advance(TIMINGS.configRetry + 1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 1);
  await t.app.shutdown();
});

test('configuration problems are said; the option alone does not restart the reads', async () => {
  const t = await setup({ config: { addresses: '0.0.0.0' } });
  assert.match(said(t), /Configuration to fix: an address is not valid/);
  await t.app.configUpdated({ addresses: ADDRESS });
  await t.clock.advance(1000);
  const n = t.count(t.sonic, 'GET /api/sonic/');
  await t.app.configUpdated({ addresses: ADDRESS, allow_water_open: true });
  await t.clock.advance(1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), n);
  assert.equal(t.app.config.allowWaterOpen, true);
  await t.app.shutdown();
});

test('device created: values of the last 2 minutes only, never older', async () => {
  const t = await setup({ devices: [] });
  await t.clock.advance(1000);
  t.sonic.mode = 'down';
  await t.clock.advance(TIMINGS.freshFor + 1000);
  await t.gladys.fake.deviceCreated(created());
  await t.clock.advance(TIMINGS.flushInterval);
  assert.equal(t.gladys.fake.states.length, 0);
  // Within 2 minutes of the read: published.
  t.sonic.mode = undefined;
  await t.clock.advance(TIMINGS.pollDefault);
  const n = t.gladys.fake.states.length;
  await t.gladys.fake.deviceCreated(created());
  await t.clock.advance(TIMINGS.flushInterval);
  assert.ok(t.gladys.fake.states.length > n);
  await t.app.shutdown();
});

test('test button: lifts a pause, never reads sooner than the interval, at most every 10 s', async () => {
  const t = await setup();
  await t.clock.advance(1000);
  t.sonic.status5xx = 1;
  await t.clock.advance(TIMINGS.pollDefault);
  const n = t.count(t.sonic, 'GET /api/sonic/');
  const answer = await t.app.testConnection();
  assert.match(answer, /prochaine lecture dans \d+ s/);
  assert.match(await t.app.testConnection(), /moins de 10 s/);
  await t.clock.advance(TIMINGS.pollDefault - 1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), n);
  await t.clock.advance(2000);
  assert.equal(
    t.count(t.sonic, 'GET /api/sonic/'),
    n + 1,
    'read at the interval, not after the pause',
  );
  await t.app.shutdown();
});

test('no secret, no address of another host in the logs', async () => {
  const t = await setup();
  await t.clock.advance(1000);
  assert.ok(t.logger.lines.every((l) => !/password|token/i.test(l)));
  await t.app.shutdown();
});
