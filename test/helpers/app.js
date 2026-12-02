// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys (the real wiring of src/handlers.js),
// fake Sonics answering as the official OpenAPI description says (in place
// of src/sonic.js `sonicRequest`, on the virtual clock of gladys-testkit),
// and a memory /data.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WatergateApp } from '../../src/app.js';
import { buildDevice } from '../../src/devices.js';
import { registerHandlers } from '../../src/handlers.js';
import { SonicError } from '../../src/sonic.js';
import { memoryStore } from '../../src/store.js';
import { testClock } from '../kit/index.mjs';

export const SELECTOR = 'watergate';
export const SERIAL = 'abcdef1234567890';
export const SERIAL2 = 'fedcba0987654321';
export const ADDRESS = '192.168.1.30';
export const ADDRESS2 = '192.168.1.31';
export const BASE = { addresses: ADDRESS };
export const ALL = { ...BASE, allow_water_open: true };

/** A logger keeping its lines. */
export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}

/** The Gladys device of a Sonic, as the user created it from the Discovery tab. */
export function created(serial = SERIAL, address = ADDRESS) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevice(gladys, { serial, address, firmware: '2024.1.0' }, 'en');
}

/** A fake Sonic: its state follows the valve requests (`follow`), after `moveMs`. */
export function fakeSonic(serial = SERIAL, overrides = {}) {
  return {
    serial,
    valve: 'open',
    flowing: true,
    meter: 567820,
    telemetry: {
      flow: 6800,
      pressure: 2320,
      temperature: 14.5,
      event: { volume: 16000, duration: 90 },
    },
    power: { battery: true, external: true, batteriesVoltage: 6800 },
    autoShutOff: { enabled: true, volumeThreshold: 300, durationThreshold: 60 },
    report: undefined,
    follow: true,
    moveMs: 1000,
    latencyMs: 20,
    /** 'down' (refused, nothing sent) | 'silent' (never answers) | undefined. */
    mode: undefined,
    /** The next this many requests answer 500. */
    status5xx: 0,
    /** Per path: a status forced (e.g. 404 for no licence), or 'silent'. */
    routes: {},
    /** Per 'METHOD /path': a latency (ms) of its own. */
    slow: {},
    requests: [],
    ...overrides,
  };
}

export function deviceState(s) {
  return {
    valveState: s.valve,
    waterFlowing: s.flowing,
    mqttConnected: true,
    wifiConnected: true,
    powerSupply: 'external',
    firmwareVersion: '2024.1.0',
    serialNumber: s.serial,
    waterMeter: {
      positive: { volume: s.meter, duration: 3908 },
      negative: { volume: 0, duration: 0 },
    },
    uptime: 1024560,
    buzzerPlaying: false,
  };
}

/** A `request` as src/sonic.js `sonicRequest`, served by the fake Sonics, on the virtual clock. */
export function fakeNetwork(clock) {
  const sonics = new Map();
  const net = {
    sonics,
    inFlight: 0,
    peak: 0,
    add(address, sonic) {
      sonics.set(address.includes(':') ? address : `${address}:80`, sonic);
      return sonic;
    },
    request(target, opts) {
      const sonic = sonics.get(`${target.host}:${target.port}`);
      return new Promise((resolve, reject) => {
        if (opts.signal?.aborted) {
          reject(new SonicError('ABORTED', 'aborted before sending'));
          return;
        }
        if (!sonic || sonic.mode === 'down') {
          clock.timers.setTimeout(() => reject(new SonicError('NETWORK', 'ECONNREFUSED')), 1);
          return;
        }
        const record = {
          method: opts.method,
          path: opts.path,
          body: opts.body,
          accept: opts.accept,
          contentType: opts.contentType,
          at: clock.elapsed,
          aborted: false,
        };
        sonic.requests.push(record);
        net.inFlight += 1;
        net.peak = Math.max(net.peak, net.inFlight);
        let done = false;
        let answer;
        const end = () => {
          if (done) return false;
          done = true;
          net.inFlight -= 1;
          clock.timers.clearTimeout(timer);
          clock.timers.clearTimeout(answer);
          return true;
        };
        const timer = clock.timers.setTimeout(() => {
          if (end()) reject(new SonicError('TIMEOUT', 'no answer in time', { sent: true }));
        }, opts.timeout);
        opts.signal?.addEventListener(
          'abort',
          () => {
            record.aborted = true;
            if (end()) reject(new SonicError('ABORTED', 'cut by a shutoff', { sent: true }));
          },
          { once: true },
        );
        const route = sonic.routes[`${opts.method} ${opts.path}`];
        if (sonic.mode === 'silent' || route === 'silent') return;
        answer = clock.timers.setTimeout(
          () => {
            if (!end()) return;
            record.answered = clock.elapsed;
            if (sonic.status5xx > 0) {
              sonic.status5xx -= 1;
              resolve({ status: 500, json: undefined });
              return;
            }
            if (typeof route === 'number') {
              resolve({ status: route, json: undefined });
              return;
            }
            resolve(serve(sonic, opts, clock));
          },
          sonic.slow[`${opts.method} ${opts.path}`] ?? sonic.latencyMs,
        );
      });
    },
  };
  return net;
}

function serve(sonic, opts, clock) {
  const key = `${opts.method} ${opts.path}`;
  switch (key) {
    case 'GET /api/sonic/':
      return { status: 200, json: deviceState(sonic) };
    case 'GET /api/sonic/valve':
      return { status: 200, json: { state: sonic.valve } };
    case 'PUT /api/sonic/valve': {
      const wanted = opts.body?.state;
      if (sonic.follow) {
        const to = wanted === 'close' ? 'closed' : 'open';
        if (sonic.valve !== to) {
          sonic.valve = wanted === 'close' ? 'closing' : 'opening';
          clock.timers.setTimeout(() => {
            sonic.valve = to;
            sonic.flowing = to === 'open';
          }, sonic.moveMs);
        }
      }
      return { status: 204, json: undefined };
    }
    case 'GET /api/sonic/telemetry':
      return { status: 200, json: sonic.telemetry };
    case 'GET /api/sonic/power':
      return { status: 200, json: sonic.power };
    case 'GET /api/sonic/auto-shut-off':
      return sonic.autoShutOff
        ? { status: 200, json: sonic.autoShutOff }
        : { status: 204, json: undefined };
    case 'GET /api/sonic/auto-shut-off/report':
      return sonic.report ? { status: 200, json: sonic.report } : { status: 204, json: undefined };
    default:
      return { status: 404, json: undefined };
  }
}

export async function setup({
  config = BASE,
  devices = [created()],
  store = memoryStore(),
  sonics = { [ADDRESS]: fakeSonic() },
  getConfigFails = 0,
  boot = true,
} = {}) {
  const clock = testClock();
  const net = fakeNetwork(clock);
  for (const [address, sonic] of Object.entries(sonics)) net.add(address, sonic);
  const logger = memoryLogger();
  const gladys = createFakeGladys({ selector: SELECTOR, config, devices });
  let fails = getConfigFails;
  let calls = 0;
  const getConfig = gladys.getConfig.bind(gladys);
  gladys.getConfig = async () => {
    calls += 1;
    // The first call is the SDK's own resynchronization (connect()).
    if (calls > 1 && fails > 0) {
      fails -= 1;
      throw new Error('Gladys unavailable');
    }
    return getConfig();
  };
  const app = new WatergateApp({
    gladys,
    logger,
    store,
    request: net.request,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  registerHandlers(gladys, app, logger);
  if (boot) await app.boot();
  await gladys.connect();
  await clock.advance(0);
  const t = {
    app,
    gladys,
    clock,
    net,
    logger,
    store,
    sonic: net.sonics.get(`${ADDRESS}:80`),
    status() {
      return gladys.fake.connectionStatus;
    },
    last(key, serial = SERIAL) {
      return gladys.fake.lastState(`ext:${SELECTOR}:watergate:${serial}:${key}`);
    },
    /** Requests of a fake Sonic matching 'METHOD /path'. */
    count(sonic, match) {
      return sonic.requests.filter((r) => `${r.method} ${r.path}` === match).length;
    },
    puts(sonic, state) {
      return sonic.requests.filter(
        (r) => r.method === 'PUT' && r.path === '/api/sonic/valve' && r.body?.state === state,
      );
    },
    /** A command from Gladys; the clock moved until it is answered (bounded). */
    async press(device, key, value = 1) {
      const feature = device.features.find((f) => f.external_id.endsWith(`:${key}`));
      let done = false;
      const ack = gladys.fake.setValue(device, feature, value).finally(() => {
        done = true;
      });
      for (let i = 0; i < 200 && !done; i += 1) {
        await clock.advance(25);
      }
      return ack;
    },
  };
  return t;
}
