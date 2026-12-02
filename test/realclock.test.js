// -----------------------------------------------------------------------------
// The app on a REAL moving clock (performance.now, setTimeout) sped up 10
// times, against a real local HTTP Sonic (gladys-testkit, src/sonic.js for
// real): the reads at the configured interval (never sooner), a shutoff
// without confirmation answered by 3.5 s and sent again at 20 s, and no
// timer left after shutdown().
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WatergateApp } from '../src/app.js';
import { FEATURES as F, TIMINGS } from '../src/constants.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { httpServer, measurePeriod, realClock, reply, spyOn } from './kit/index.mjs';
import { SERIAL, created, deviceState, fakeSonic, memoryLogger } from './helpers/app.js';

const SPEED = 10;

test('real clock: reads every interval, answers a shutoff by 3.5 s, sends it again at 20 s, leaves no timer', async (t) => {
  const sonic = fakeSonic(SERIAL);
  const srv = await httpServer({
    routes: {
      'GET /api/sonic/': () => deviceState(sonic),
      'GET /api/sonic/telemetry': () => sonic.telemetry,
      'GET /api/sonic/power': () => sonic.power,
      'GET /api/sonic/auto-shut-off': () => sonic.autoShutOff,
      'GET /api/sonic/auto-shut-off/report': () => reply(204),
      // Never applied: the shutoff is never seen closed.
      'PUT /api/sonic/valve': () => reply(204),
    },
  });
  const clock = realClock({ speed: SPEED });
  const live = new Set();
  const timers = {
    setTimeout: (fn, ms) => {
      const h = clock.timers.setTimeout(() => {
        live.delete(h);
        fn();
      }, ms);
      live.add(h);
      return h;
    },
    setInterval: (fn, ms) => {
      const h = clock.timers.setInterval(fn, ms);
      live.add(h);
      return h;
    },
    clearTimeout: (h) => {
      live.delete(h);
      clock.timers.clearTimeout(h);
    },
    clearInterval: (h) => {
      live.delete(h);
      clock.timers.clearInterval(h);
    },
  };
  const device = created(SERIAL, `127.0.0.1:${srv.port}`);
  const gladys = createFakeGladys({
    selector: 'watergate',
    config: { addresses: `127.0.0.1:${srv.port}`, poll_interval: 10 },
    devices: [device],
  });
  const app = new WatergateApp({
    gladys,
    logger: memoryLogger(),
    store: memoryStore(),
    monotonic: clock.monotonic,
    timers,
  });
  registerHandlers(gladys, app);
  t.after(async () => {
    await app.shutdown();
    clock.close();
    await srv.close();
  });
  const poll = spyOn(app, 'poll', clock);
  await app.boot();
  await gladys.connect();
  await measurePeriod(poll, { count: 3, period: 10_000, timeoutMs: 8000 });
  assert.equal(gladys.fake.lastState(`${device.external_id}:${F.VALVE}`), 1);

  const feature = device.features.find((f) => f.external_id.endsWith(`:${F.WATER_CLOSE}`));
  const clickAt = clock.monotonic();
  const ack = await gladys.fake.setValue(device, feature, 1);
  const answeredAfter = clock.monotonic() - clickAt;
  assert.equal(ack.success, true);
  assert.ok(answeredAfter <= TIMINGS.commandAnswerBy + 500, `answered after ${answeredAfter} ms`);
  assert.equal(srv.count('PUT /api/sonic/valve'), 1);
  const until = performance.now() + (TIMINGS.stopCheck + 8000) / SPEED;
  while (srv.count('PUT /api/sonic/valve') < 2 && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(srv.count('PUT /api/sonic/valve'), 2, 'sent again at 20 s');
  const gap = srv.requests.filter((r) => r.method === 'PUT').map((r) => r.at);
  assert.ok(
    (gap[1] - gap[0]) * SPEED >= TIMINGS.stopCheck - 500,
    `resent after ${(gap[1] - gap[0]) * SPEED} ms`,
  );

  await app.shutdown();
  assert.equal(live.size, 0, `${live.size} timer(s) left after shutdown`);
  const requests = srv.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 3000 / SPEED));
  assert.equal(srv.requests.length, requests, 'nothing after shutdown');
});
