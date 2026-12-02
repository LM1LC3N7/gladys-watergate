// -----------------------------------------------------------------------------
// The valve commands. Louis's rule: shutting the water off never held back,
// kept and sent again until the valve is seen closed, given up 24 h after
// its first send (monotonic); turning it on behind an option off by default,
// checked at the click and again right before the request; never a switch;
// nothing clicked before a shutoff leaves after it; Gladys answered by 3.5 s.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRIORITY } from '../src/app.js';
import { FEATURES as F, TIMINGS } from '../src/constants.js';
import { memoryStore } from '../src/store.js';
import {
  ADDRESS,
  ADDRESS2,
  ALL,
  BASE,
  SERIAL,
  SERIAL2,
  created,
  fakeSonic,
  setup,
} from './helpers/app.js';

const said = (t) => t.status().message.en;
const HOUR = 3_600_000;
/** What Gladys was answered (data on success, error on refusal). */
const text = (ack) => String(ack?.data ?? ack?.error ?? '');
const device = () => created();

/** Moves the clock until every promise is settled (bounded: fails, never hangs). */
async function settled(t, promises) {
  let done = 0;
  for (const p of promises) p.finally(() => (done += 1)).catch(() => {});
  for (let i = 0; i < 400 && done < promises.length; i += 1) await t.clock.advance(25);
  assert.equal(done, promises.length, 'not answered within 10 s');
  return Promise.all(promises);
}

const click = (t, d, key) =>
  t.gladys.fake.setValue(
    d,
    d.features.find((f) => f.external_id.endsWith(`:${key}`)),
    1,
  );

/** Moves the clock in small steps (the SDK needs a few event-loop turns per message). */
async function step(t, ms) {
  for (let done = 0; done < ms; done += 10) await t.clock.advance(10);
}

async function ready(options = {}) {
  const t = await setup(options);
  await t.clock.advance(1000);
  return t;
}

test('by default: the shutoff leaves without any option, confirmed by a read; turning on refused', async () => {
  const t = await ready({ config: BASE });
  const open = await t.press(device(), F.WATER_OPEN);
  assert.equal(open.success, false);
  assert.match(
    said(t),
    /turning the water on is not allowed in the configuration\. Nothing sent\./,
  );
  assert.equal(t.puts(t.sonic, 'open').length, 0);

  const close = await t.press(device(), F.WATER_CLOSE);
  assert.equal(close.success, true);
  assert.match(text(close), /fait, vu par le Sonic/);
  const [put] = t.puts(t.sonic, 'close');
  assert.equal(put.contentType, 'application/vnd.wtg.local.valve-change.v1+json');
  assert.equal(t.sonic.valve, 'closed');
  assert.equal(t.app.stops.size, 0, 'seen closed: let go');
  assert.equal(t.store.data?.stops, undefined);
  await t.app.shutdown();
});

test('the shutoff refuses nothing: a value other than 1 is the only refusal', async () => {
  const t = await ready();
  const ack = await t.press(device(), F.WATER_CLOSE, 0);
  assert.equal(ack.success, false);
  assert.equal(t.puts(t.sonic, 'close').length, 0);
  await t.app.shutdown();
});

test('not seen closed: kept in /data, sent again at 20 s three times, then held every 10 min', async () => {
  const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
  const ack = await t.press(device(), F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.match(said(t), /shutoff sent, not seen closed yet: kept and sent again/);
  assert.equal(t.store.data.stops[0].serial, SERIAL);
  assert.equal(t.store.data.stops[0].host, ADDRESS);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  const first = t.puts(t.sonic, 'close')[0].at;
  const to = (at) => t.clock.advance(at - t.clock.elapsed);
  await to(first + TIMINGS.stopCheck - 100);
  assert.equal(t.puts(t.sonic, 'close').length, 1, 'not before 20 s');
  for (let i = 2; i <= 4; i += 1) {
    await to(first + (i - 1) * TIMINGS.stopCheck + 1000);
    assert.equal(t.puts(t.sonic, 'close').length, i);
  }
  await to(first + 4 * TIMINGS.stopCheck + 2000);
  assert.equal(t.puts(t.sonic, 'close').length, 4, 'held: not every 20 s any more');
  await t.clock.advance(TIMINGS.statusEvery);
  assert.match(said(t), /1 held: sent again every 10 min/);
  await t.clock.advance(TIMINGS.stopHeldEvery);
  assert.equal(t.puts(t.sonic, 'close').length, 5);
  // Seen closed at last (the user closed it by hand): let go at the next check.
  t.sonic.valve = 'closed';
  await t.clock.advance(TIMINGS.stopHeldEvery + 1000);
  assert.equal(t.app.stops.size, 0);
  assert.equal(t.puts(t.sonic, 'close').length, 5);
  await t.app.shutdown();
});

test('given up 24 h after its first send, on the monotonic clock; said in the status', async () => {
  const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
  await t.press(device(), F.WATER_CLOSE);
  for (let elapsed = 0; elapsed < TIMINGS.stopExpiry + TIMINGS.stopHeldEvery * 2;) {
    await t.clock.advance(TIMINGS.stopHeldEvery);
    elapsed += TIMINGS.stopHeldEvery;
    if (elapsed < TIMINGS.stopExpiry - TIMINGS.stopHeldEvery) {
      assert.equal(t.app.stops.size, 1, `kept at ${elapsed / 3_600_000} h`);
    }
  }
  assert.equal(t.app.stops.size, 0);
  await t.clock.advance(TIMINGS.statusEvery);
  assert.match(said(t), /Shutoff given up after 24 h/);
  await t.app.shutdown();
});

test('a shutoff that never left is never given up (the 24 h start at the first send)', async () => {
  const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
  t.sonic.mode = 'down';
  await t.press(device(), F.WATER_CLOSE);
  for (let i = 0; i < 30; i += 1) await t.clock.advance(HOUR);
  assert.equal(t.app.stops.size, 1, 'kept: never left');
  t.sonic.mode = undefined;
  t.sonic.follow = true;
  await t.clock.advance(TIMINGS.stopHeldEvery + 2000);
  assert.ok(t.puts(t.sonic, 'close').length >= 1);
  await t.clock.advance(TIMINGS.stopHeldEvery + 2000);
  assert.equal(t.app.stops.size, 0, 'seen closed');
  await t.app.shutdown();
});

test('the shutoff cuts a read in flight, and leaves at once', async () => {
  const t = await ready();
  t.sonic.routes['GET /api/sonic/telemetry'] = 'silent';
  await t.clock.advance(TIMINGS.pollDefault + 100);
  const stuck = t.sonic.requests.at(-1);
  assert.equal(stuck.path, '/api/sonic/telemetry');
  const clickAt = t.clock.elapsed;
  const ack = click(t, device(), F.WATER_CLOSE);
  await step(t, 50);
  assert.equal(stuck.aborted, true, 'the stuck read is cut');
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  assert.ok(t.puts(t.sonic, 'close')[0].at - clickAt <= 50, 'at once');
  await settled(t, [ack]);
  assert.equal(t.net.peak, 1, 'never two requests in flight');
  await t.app.shutdown();
});

test('the shutoff ignores a 5xx pause, a failing /data, a missing configuration', async () => {
  const t = await ready({ store: memoryStore(null, { failing: true }) });
  t.sonic.status5xx = 1;
  await t.clock.advance(TIMINGS.pollDefault);
  assert.ok(t.app.polled[0].pauseUntil > t.clock.elapsed, 'paused');
  const ack = await t.press(device(), F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  assert.equal(t.sonic.valve, 'closed');
  await t.app.shutdown();
});

test('never heard: sent to the address of the device created in Gladys', async () => {
  const t = await setup({ getConfigFails: 100 });
  await t.clock.advance(1000);
  assert.equal(t.count(t.sonic, 'GET /api/sonic/'), 0, 'no configuration, no read');
  const ack = await t.press(device(), F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  await t.app.shutdown();
});

test('no address known: kept, and sent as soon as the Sonic is read', async () => {
  const bare = { ...device(), params: [] };
  const fresh = await setup({ getConfigFails: 100 });
  const ack = await fresh.press(bare, F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.match(fresh.status().message.en, /address not known yet/);
  assert.equal(fresh.puts(fresh.sonic, 'close').length, 0);
  await fresh.app.configUpdated(BASE);
  await fresh.clock.advance(1000);
  assert.equal(fresh.puts(fresh.sonic, 'close').length, 1);
  await fresh.app.shutdown();
});

test('restart: a shutoff kept in /data leaves at boot, before the configuration is read', async () => {
  const store = memoryStore({
    stops: [{ serial: SERIAL, host: ADDRESS, port: 80, name: 'Sonic', at: Date.UTC(2099, 0, 1) }],
  });
  const t = await setup({
    store,
    getConfigFails: 100,
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) },
  });
  await t.clock.advance(100);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  assert.ok(store.data.stops[0].at < Date.UTC(2099, 0, 1), 'a future date taken as now');
  await t.clock.advance(TIMINGS.stopCheck + 500);
  assert.equal(t.puts(t.sonic, 'close').length, 2);
  await t.app.shutdown();
  assert.equal(store.data.stops.length, 1, 'still kept at shutdown');
});

test('deleting the device gives its shutoff up', async () => {
  const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
  await t.press(device(), F.WATER_CLOSE);
  assert.equal(t.app.stops.size, 1);
  await t.gladys.fake.deviceDeleted(device());
  assert.equal(t.app.stops.size, 0);
  await t.clock.advance(TIMINGS.stopCheck * 2);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  await t.app.shutdown();
});

test('turning on: allowed, decided on a read after the click, confirmed by a later read', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  const before = t.count(t.sonic, 'GET /api/sonic/');
  const ack = await t.press(device(), F.WATER_OPEN);
  assert.equal(ack.success, true);
  assert.match(said(t), /done, seen by the Sonic/);
  assert.equal(t.puts(t.sonic, 'open').length, 1);
  const put = t.puts(t.sonic, 'open')[0];
  const reads = t.sonic.requests.filter((r) => r.path === '/api/sonic/');
  assert.ok(reads.length >= before + 2);
  assert.ok(reads[before].at < put.at, 'a read after the click, before the request');
  await t.app.shutdown();
});

test('turning on: already open, moving, unknown, another Sonic, not read yet: nothing sent', async () => {
  const t = await ready({ config: ALL });
  assert.match(text(await t.press(device(), F.WATER_OPEN)), /déjà ouverte/);
  t.sonic.valve = 'closing';
  assert.equal((await t.press(device(), F.WATER_OPEN)).success, false);
  t.sonic.valve = 'unknown';
  assert.equal((await t.press(device(), F.WATER_OPEN)).success, false);
  t.sonic.valve = 'closed';
  t.sonic.serial = SERIAL2;
  const other = await t.press(device(), F.WATER_OPEN);
  assert.equal(other.success, false);
  assert.match(said(t), /another Sonic answers at this address/);
  const never = await t.press(created('zzzz99999'), F.WATER_OPEN);
  assert.equal(never.success, false);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('turning on: the option read again right before the request', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.latencyMs = 500;
  const ack = click(t, device(), F.WATER_OPEN);
  await step(t, 100);
  await t.app.configUpdated({ ...BASE, allow_water_open: false });
  const [result] = await settled(t, [ack]);
  assert.equal(result.success, false);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('turning on: refused while a shutoff is kept; a shutoff cancels the turn-on still waiting', async () => {
  const t = await ready({
    config: ALL,
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) },
  });
  await t.press(device(), F.WATER_CLOSE);
  await t.clock.advance(TIMINGS.stopCheck + 1000);
  assert.equal(t.app.stops.size, 1);
  const refused = await t.press(device(), F.WATER_OPEN);
  assert.equal(refused.success, false);
  assert.match(said(t), /a shutoff of this Sonic is kept/);
  await t.gladys.fake.deviceDeleted(device());

  // Turn-on reading (slow), then a shutoff: the turn-on never leaves after it.
  t.sonic.valve = 'closed';
  t.sonic.follow = true;
  t.sonic.latencyMs = 600;
  const open = click(t, device(), F.WATER_OPEN);
  await step(t, 100);
  const close = click(t, device(), F.WATER_CLOSE);
  const [o, c] = await settled(t, [open, close]);
  assert.equal(o.success, false);
  assert.equal(c.success, true);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('a turn-on on the wire: the shutoff leaves right after it, Gladys answered by 3.5 s', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.routes['PUT /api/sonic/valve'] = 'silent';
  const open = click(t, device(), F.WATER_OPEN);
  await step(t, 200);
  assert.equal(t.puts(t.sonic, 'open').length, 1);
  // The shutoff waits for the turn-on on the wire, and is itself unanswered.
  const clickAt = t.clock.elapsed;
  const close = click(t, device(), F.WATER_CLOSE).then((a) => ({ ...a, at: t.clock.elapsed }));
  const [o, c] = await settled(t, [open, close]);
  assert.equal(o.success, true, 'it may have left: never "nothing sent"');
  assert.match(text(o), /sans confirmation/);
  assert.equal(c.success, true);
  assert.ok(c.at - clickAt <= TIMINGS.commandAnswerBy, `answered after ${c.at - clickAt} ms`);
  const close1 = t.puts(t.sonic, 'close')[0];
  assert.ok(close1.at > t.puts(t.sonic, 'open')[0].at, 'after the turn-on, never before');
  await t.app.shutdown();
});

test('turning on without effect: "sent, without confirmation", then said in the status at 20 s', async () => {
  const t = await ready({
    config: ALL,
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) },
  });
  t.sonic.valve = 'closed';
  const ack = await t.press(device(), F.WATER_OPEN);
  assert.equal(ack.success, true);
  assert.match(text(ack), /sans confirmation/);
  await t.clock.advance(21_000 + TIMINGS.statusEvery);
  assert.match(said(t), /did not show it open within 20 s/);
  await t.app.shutdown();
});

test('turning on, the Sonic refuses (4xx) or is down: "Nothing sent"', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.routes['PUT /api/sonic/valve'] = 400;
  const ack = await t.press(device(), F.WATER_OPEN);
  assert.equal(ack.success, false);
  assert.match(text(ack), /Rien envoyé/);
  await t.app.shutdown();
});

test('a scene shutting 4 slow Sonics: all 4 shut, answered by 3.5 s; one down does not stop the rest', async () => {
  const addresses = ['192.168.1.40', '192.168.1.41', '192.168.1.42', '192.168.1.43'];
  const serials = ['aaaa1111', 'bbbb2222', 'cccc3333', 'dddd4444'];
  const sonics = Object.fromEntries(
    addresses.map((a, i) => [a, fakeSonic(serials[i], { latencyMs: 800 })]),
  );
  sonics[addresses[3]].mode = 'down';
  const devices = addresses.map((a, i) => created(serials[i], a));
  const t = await setup({ config: { addresses: addresses.join(',') }, devices, sonics });
  await t.clock.advance(6000);
  const start = t.clock.elapsed;
  const acks = devices.map((d) =>
    click(t, d, F.WATER_CLOSE).then((a) => ({ ...a, at: t.clock.elapsed })),
  );
  const results = await settled(t, acks);
  for (const r of results) {
    assert.equal(r.success, true);
    assert.ok(r.at - start <= TIMINGS.commandAnswerBy + 50, `answered after ${r.at - start} ms`);
  }
  for (const a of addresses.slice(0, 3)) {
    assert.equal(t.puts(sonics[a], 'close').length, 1, a);
  }
  await t.app.shutdown();
});

test('no secret and no text in the stops kept: only serial, address, name, date', async () => {
  const t = await ready({
    config: { addresses: `${ADDRESS},${ADDRESS2}` },
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }), [ADDRESS2]: fakeSonic(SERIAL2) },
  });
  await t.press(device(), F.WATER_CLOSE);
  assert.deepEqual(Object.keys(t.store.data.stops[0]).sort(), [
    'at',
    'host',
    'name',
    'port',
    'serial',
  ]);
  await t.app.shutdown();
});

test('/data unreadable: the shutoff still leaves, and never writes over the file', async () => {
  const store = memoryStore(null, { unreadable: 'io' });
  const t = await ready({ store });
  const ack = await t.press(device(), F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  assert.equal(store.saves, 0);
  await t.app.shutdown();
  assert.equal(store.saves, 0);
});

test('turning on: never sent more than 2 s after the click (waiting behind a slow read)', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.slow['GET /api/sonic/telemetry'] = 2500;
  const before = t.sonic.requests.length;
  for (let i = 0; i < 4000; i += 1) {
    const last = t.sonic.requests.at(-1);
    if (t.sonic.requests.length > before && last.path === '/api/sonic/telemetry') break;
    await t.clock.advance(10);
  }
  assert.equal(t.sonic.requests.at(-1).path, '/api/sonic/telemetry', 'a slow read in flight');
  const ack = click(t, device(), F.WATER_OPEN);
  const [result] = await settled(t, [ack]);
  assert.equal(result.success, false);
  assert.match(text(result), /2 s/);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('turning on: refused while the reads are paused after a 5xx', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.status5xx = 1;
  await t.clock.advance(TIMINGS.pollDefault);
  const ack = await t.press(device(), F.WATER_OPEN);
  assert.equal(ack.success, false);
  assert.match(text(ack), /lectures en pause/);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('a shutoff is confirmed only by its own Sonic (same serial), never by another one at the address', async () => {
  const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
  t.sonic.serial = SERIAL2;
  t.sonic.valve = 'closed';
  const ack = await t.press(device(), F.WATER_CLOSE);
  assert.equal(ack.success, true);
  assert.match(text(ack), /pas encore vue fermée/);
  await t.clock.advance(TIMINGS.stopCheck + 1000);
  assert.equal(t.app.stops.size, 1, 'still kept');
  assert.equal(t.puts(t.sonic, 'close').length, 2);
  await t.app.shutdown();
});

test('turning on: refused while /data is unreadable or not read yet (a shutoff kept in it is unknown)', async () => {
  const kept = {
    stops: [{ serial: SERIAL, host: ADDRESS, port: 80, name: 'Sonic', at: Date.UTC(2026, 0, 1) }],
  };
  // Unreadable (I/O): the shutoff in it is not known, nothing opens.
  const io = await ready({ config: ALL, store: memoryStore(kept, { unreadable: 'io' }) });
  io.sonic.valve = 'closed';
  const refused = await io.press(device(), F.WATER_OPEN);
  assert.equal(refused.success, false);
  assert.match(text(refused), /\/data ne peut pas.*Rien envoyé/);
  assert.equal(io.puts(io.sonic, 'open').length, 0);
  await io.app.shutdown();

  // Not read yet (a slow load): refused too, then the shutoff read from /data refuses it.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const inner = memoryStore(kept);
  const slowLoad = {
    ...inner,
    load: async () => (await gate, inner.load()),
    save: (d) => inner.save(d),
  };
  const t = await setup({ config: ALL, store: slowLoad, boot: false });
  const booting = t.app.boot();
  await t.clock.advance(1000);
  t.sonic.valve = 'closed';
  t.sonic.follow = false;
  const early = await t.press(device(), F.WATER_OPEN);
  assert.equal(early.success, false);
  assert.match(said(t), /\/data cannot be read \(yet\)/);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  release();
  await booting;
  await t.clock.advance(100);
  assert.equal(t.app.stops.size, 1, 'the shutoff of /data now known');
  const later = await t.press(device(), F.WATER_OPEN);
  assert.equal(later.success, false);
  assert.equal(t.puts(t.sonic, 'open').length, 0);
  await t.app.shutdown();
});

test('a slow /data never delays the shutoff (the save is not awaited)', async () => {
  let t;
  const timers = { setTimeout: (...a) => t.clock.timers.setTimeout(...a) };
  t = await ready({ store: memoryStore(null, { slow: 5000, timers }) });
  const clickAt = t.clock.elapsed;
  const ack = click(t, device(), F.WATER_CLOSE);
  await step(t, 100);
  assert.equal(t.puts(t.sonic, 'close').length, 1, 'left within 100 ms');
  assert.ok(t.puts(t.sonic, 'close')[0].at - clickAt <= 100);
  await settled(t, [ack]);
  // The last save at shutdown waits for the slow /data (2 s at most).
  await settled(t, [t.app.shutdown()]);
});

test('a turn-on waiting behind another never leaves after a shutoff lifted in between', async () => {
  const t = await ready({ config: ALL });
  t.sonic.valve = 'closed';
  t.sonic.moveMs = 100;
  // Two turn-ons in a row: the second waits for the first (one at a time per Sonic).
  const first = click(t, device(), F.WATER_OPEN);
  const second = click(t, device(), F.WATER_OPEN);
  await step(t, 200);
  assert.equal(t.puts(t.sonic, 'open').length, 1, 'the first left');
  // A shutoff, then lifted (the device deleted) while the second still waits.
  const close = click(t, device(), F.WATER_CLOSE);
  await step(t, 200);
  assert.equal(t.puts(t.sonic, 'close').length, 1);
  await t.gladys.fake.deviceDeleted(device());
  assert.equal(t.app.stops.size, 0);
  const [, b] = await settled(t, [first, second, close]);
  assert.equal(b.success, false);
  assert.match(text(b), /annulé par une coupure/);
  assert.equal(t.puts(t.sonic, 'open').length, 1, 'the second never left');
  await t.app.shutdown();
});

for (const [why, answer] of [
  ['answered 404', 404],
  ['never answered', 'silent'],
]) {
  test(`given up 24 h after its first send, the shutoff ${why}`, async () => {
    const t = await ready({ sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) } });
    t.sonic.routes['PUT /api/sonic/valve'] = answer;
    await t.press(device(), F.WATER_CLOSE);
    let elapsed = 0;
    for (; elapsed < TIMINGS.stopExpiry - TIMINGS.stopHeldEvery; elapsed += TIMINGS.stopHeldEvery) {
      await t.clock.advance(TIMINGS.stopHeldEvery);
    }
    assert.equal(t.app.stops.size, 1, 'kept before 24 h');
    for (let i = 0; i < 4; i += 1) await t.clock.advance(TIMINGS.stopHeldEvery);
    assert.equal(t.app.stops.size, 0, 'given up after 24 h');
    await t.app.shutdown();
  });
}

test('the queue of a Sonic: a shutoff first, then a command, then a read', async () => {
  const t = await ready();
  const target = t.app.targetFor({ host: '192.168.1.99', port: 80, label: '192.168.1.99' });
  const held = await t.app.acquire(target, PRIORITY.READ);
  const order = [];
  const take = (name, priority) =>
    t.app.acquire(target, priority).then((s) => {
      order.push(name);
      s.release();
    });
  const all = [
    take('read', PRIORITY.READ),
    take('command', PRIORITY.COMMAND),
    take('stop', PRIORITY.STOP),
  ];
  held.release();
  await Promise.all(all);
  assert.deepEqual(order, ['stop', 'command', 'read']);
  await t.app.shutdown();
});

test('restart: a shutoff kept without an address is kept, and leaves once the Sonic is read', async () => {
  const store = memoryStore({
    stops: [{ serial: SERIAL, name: 'Sonic', at: Date.UTC(2026, 0, 1) }],
  });
  const t = await setup({
    store,
    config: { addresses: '' },
    devices: [{ ...device(), params: [] }],
    sonics: { [ADDRESS]: fakeSonic(SERIAL, { follow: false }) },
  });
  await t.clock.advance(1000);
  assert.equal(t.app.stops.size, 1, 'kept by serial alone');
  assert.equal(t.puts(t.sonic, 'close').length, 0);
  await t.app.configUpdated(BASE);
  await t.clock.advance(1000);
  assert.equal(t.puts(t.sonic, 'close').length, 1, 'sent once heard');
  await t.app.shutdown();
  assert.equal(store.data.stops[0].serial, SERIAL);
});
