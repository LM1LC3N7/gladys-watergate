// -----------------------------------------------------------------------------
// The only network access: one HTTP request at a time to a Sonic, on a
// connection of its own (`agent: false`, `Connection: close`: never a
// pipeline, never a kept-alive socket a stuck answer could hold), bounded in
// time and in size (the length announced, then the bytes read), abortable
// (a shutoff cuts a read in flight); and the strict readers of the answers
// (pure): an unknown or out-of-range value stays unknown, never 0.
// -----------------------------------------------------------------------------

import { request as httpRequest } from 'node:http';
import { LIMITS, TIMINGS, VALVE_STATES } from './constants.js';

/** An error of a request: `code` (TIMEOUT, ABORTED, TOO_BIG, NETWORK, BAD_ANSWER), `sent`. */
export class SonicError extends Error {
  constructor(code, message, { sent = false } = {}) {
    super(message);
    this.code = code;
    /** Whether the request may have reached the Sonic (the TCP connection opened). */
    this.sent = sent;
  }
}

const isJsonType = (type) =>
  typeof type === 'string' && /^application\/([a-z0-9.+-]*\+)?json\b/i.test(type.trim());

/**
 * One request. `target`: `{ host, port }`. Resolves `{ status, json }` (json
 * undefined without a JSON body), rejects with a SonicError.
 */
export function sonicRequest(
  target,
  {
    method = 'GET',
    path,
    accept,
    contentType,
    body,
    timeout,
    signal,
    maxBytes = LIMITS.responseBytes,
    timers = globalThis,
  },
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new SonicError('ABORTED', 'aborted before sending'));
      return;
    }
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    let settled = false;
    let connected = false;
    let req;
    let timer;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (!err) {
        resolve(value);
        return;
      }
      // Rejected once the socket is closed (bounded): a shutoff opens its own
      // connection only after the read it cut let go of the Sonic.
      if (!req || req.closed === true) {
        reject(err);
        return;
      }
      let done = false;
      const after = () => {
        if (done) return;
        done = true;
        timers.clearTimeout(wait);
        reject(err);
      };
      const wait = timers.setTimeout(after, TIMINGS.abortWait);
      req.once('close', after);
      req.destroy();
    };
    const onAbort = () =>
      finish(new SonicError('ABORTED', 'cut by a shutoff', { sent: connected }));
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = timers.setTimeout(
      () => finish(new SonicError('TIMEOUT', 'no answer in time', { sent: connected })),
      timeout,
    );
    try {
      req = httpRequest({
        host: target.host,
        port: target.port,
        method,
        path,
        agent: false,
        headers: {
          Connection: 'close',
          ...(accept ? { Accept: accept } : {}),
          ...(payload
            ? { 'Content-Type': contentType, 'Content-Length': String(payload.length) }
            : {}),
        },
      });
    } catch (err) {
      finish(new SonicError('NETWORK', err.code ?? 'invalid request'));
      return;
    }
    req.on('socket', (socket) => {
      socket.once('connect', () => {
        connected = true;
      });
    });
    req.on('error', (err) =>
      finish(new SonicError('NETWORK', err.code ?? 'network error', { sent: connected })),
    );
    req.on('response', (res) => {
      connected = true;
      const length = Number(res.headers['content-length']);
      if (Number.isFinite(length) && length > maxBytes) {
        res.destroy();
        finish(new SonicError('TOO_BIG', 'answer too large', { sent: true }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          finish(new SonicError('TOO_BIG', 'answer too large', { sent: true }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', () => finish(new SonicError('NETWORK', 'answer cut', { sent: true })));
      res.on('end', () => {
        const status = res.statusCode;
        let json;
        if (size > 0 && isJsonType(res.headers['content-type'])) {
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            finish(new SonicError('BAD_ANSWER', 'unreadable answer', { sent: true }));
            return;
          }
        }
        finish(undefined, { status, json });
      });
    });
    req.end(payload);
  });
}

// --- Readers (pure) ------------------------------------------------------------

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (o, key) => (isObject(o) && Object.hasOwn(o, key) ? o[key] : undefined);
const bool = (v) => (v === true ? 1 : v === false ? 0 : undefined);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const num = (v, min, max) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;

/** A serial number usable in an external id: letters, digits, `-`, `_` only. */
export const SERIAL = /^[A-Za-z0-9_-]{1,64}$/;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * GET /api/sonic/ (v1, v2 or v3): `{ serial, firmware, valve, flowing, meter }`
 * or undefined when it is not a device state. `meter` (L): the positive
 * meter (v2, v3: the flow in the direction of the Sonic), the differential
 * one in v1.
 */
export function parseState(json) {
  if (!isObject(json)) return undefined;
  const serial = own(json, 'serialNumber');
  const valve = own(json, 'valveState');
  const state = {
    serial: typeof serial === 'string' && SERIAL.test(serial) ? serial : undefined,
    firmware:
      typeof own(json, 'firmwareVersion') === 'string'
        ? json.firmwareVersion.replace(CONTROL, ' ').slice(0, LIMITS.firmware)
        : undefined,
    valve: VALVE_STATES.includes(valve) ? valve : undefined,
    flowing: bool(own(json, 'waterFlowing')),
    meter: undefined,
  };
  const meter = own(json, 'waterMeter');
  const positive = own(meter, 'positive');
  const volume = positive !== undefined ? own(positive, 'volume') : own(meter, 'volume');
  state.meter = int(volume, 0, LIMITS.meterLiters);
  // Neither a serial nor a valve state: not a Sonic answer.
  if (state.serial === undefined && state.valve === undefined) return undefined;
  return state;
}

/** GET /api/sonic/valve: the valve state, else undefined. */
export function parseValve(json) {
  const state = own(json, 'state');
  return VALVE_STATES.includes(state) ? state : undefined;
}

/**
 * GET /api/sonic/telemetry: `{ flow (ml/min), pressure (mbar), temperature (°C),
 * eventVolume (ml) }`; a value named in `errors` is unknown. An event is left
 * out when no water flows: its volume is 0 only when the flow is known and 0.
 */
export function parseTelemetry(json) {
  if (!isObject(json)) return undefined;
  const errors = Array.isArray(own(json, 'errors')) ? json.errors : [];
  const ok = (key) => !errors.includes(key);
  const flow = ok('flow') ? int(own(json, 'flow'), 0, LIMITS.flowMlPerMin) : undefined;
  const pressure = ok('pressure') ? int(own(json, 'pressure'), 0, LIMITS.pressureMbar) : undefined;
  const temperature = ok('temperature') ? num(own(json, 'temperature'), -20, 100) : undefined;
  const event = own(json, 'event');
  let eventVolume;
  if (event !== undefined) {
    eventVolume = int(own(event, 'volume'), 0, LIMITS.meterLiters);
  } else if (flow === 0) {
    eventVolume = 0;
  }
  return { flow, pressure, temperature, eventVolume };
}

/** GET /api/sonic/power: `{ onBattery }` 1 on batteries only, 0 on external power. */
export function parsePower(json) {
  if (!isObject(json)) return undefined;
  const battery = own(json, 'battery');
  const external = own(json, 'external');
  if (external === true) return { onBattery: 0 };
  if (external === false && battery === true) return { onBattery: 1 };
  return { onBattery: undefined };
}

/** GET /api/sonic/auto-shut-off: `{ enabled, volume (L), duration (min) }`; 204: all unknown. */
export function parseAutoShutOff(status, json) {
  if (status === 204 || !isObject(json)) {
    return { enabled: undefined, volume: undefined, duration: undefined };
  }
  return {
    enabled: bool(own(json, 'enabled')),
    volume: int(own(json, 'volumeThreshold'), 15, 3000),
    duration: int(own(json, 'durationThreshold'), 15, 180),
  };
}

const REPORT_TYPES = ['VOLUME_THRESHOLD', 'DURATION_THRESHOLD'];

/** GET /api/sonic/auto-shut-off/report: `{ present }` (204: no report), with its type. */
export function parseReport(status, json) {
  if (status === 204) return { present: false };
  const type = own(json, 'type');
  if (!REPORT_TYPES.includes(type)) return undefined;
  return {
    present: true,
    type,
    timestamp: int(own(json, 'timestamp'), 0, Number.MAX_SAFE_INTEGER),
  };
}

/** ml/min -> m³/h (exact: 60 / 1 000 000), rounded to 4 decimals (0.1 L/min). */
export const mlPerMinToCubicMetersPerHour = (v) => Math.round(v * 0.6) / 10_000;
/** ml -> L. */
export const mlToLiters = (v) => v / 1000;
