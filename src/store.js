// -----------------------------------------------------------------------------
// What must survive a restart, in /data (the only writable place of the
// container), in watergate-state.json, readable by the container user only
// (0600):
//   - `stops`: the shutoffs clicked and not yet seen applied, `{ serial,
//     host, port, name, at }` (`at`: wall time of the click, a future one
//     taken as now; `host`/`port`: where the Sonic was last heard, absent
//     when never known: then sent once the Sonic is read): sent again after
//     a restart from this file alone, before the configuration is read,
//     until a read shows the valve closed (or given up);
//   - `meters`: per serial, the highest water meter published (litres): a
//     lifetime counter never goes down in Gladys, even after a restart.
// Nothing secret: the local API has no credentials. Read back strictly (only
// the known keys of the expected shape, never an inherited or `__proto__`
// key). A file that cannot be read (I/O error) is never taken for an empty
// one: src/app.js reads it again every 10 s.
// -----------------------------------------------------------------------------

import { open, readFile, rename, writeFile } from 'node:fs/promises';
import { LIMITS } from './constants.js';
import { SERIAL } from './sonic.js';
import { parseAddress } from './config.js';

export const STATE_FILE = '/data/watergate-state.json';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * `load()` -> `{ ok: true, data }` (data null when there is no file) |
 * `{ ok: false, reason: 'io' | 'invalid' }`. `save(data)`: one write at a
 * time, replaced atomically.
 */
export function fileStore(path = STATE_FILE) {
  let chain = Promise.resolve();
  return {
    async load() {
      let handle;
      try {
        handle = await open(path, 'r');
      } catch (err) {
        return err?.code === 'ENOENT' ? { ok: true, data: null } : { ok: false, reason: 'io' };
      }
      try {
        const { size } = await handle.stat();
        if (size > LIMITS.stateFile) {
          return { ok: false, reason: 'invalid' };
        }
        const text = await readFile(handle, 'utf8');
        return { ok: true, data: JSON.parse(text) };
      } catch (err) {
        return { ok: false, reason: err instanceof SyntaxError ? 'invalid' : 'io' };
      } finally {
        await handle.close().catch(() => {});
      }
    },
    save(data) {
      const text = JSON.stringify(data);
      const write = chain.then(async () => {
        const temporary = `${path}.tmp`;
        await writeFile(temporary, text, { mode: 0o600 });
        await rename(temporary, path);
      });
      chain = write.catch(() => {});
      return write;
    },
  };
}

/** For the tests: the same JSON round trip as the file; `failing` refuses every save. */
export function memoryStore(
  initial = null,
  { failing = false, unreadable, slow = 0, timers } = {},
) {
  return {
    data: initial === null ? null : JSON.parse(JSON.stringify(initial)),
    saves: 0,
    loads: 0,
    failing,
    /** 'io' | 'invalid' | undefined: what `load()` answers while set. */
    unreadable,
    async load() {
      this.loads += 1;
      if (this.unreadable) {
        return { ok: false, reason: this.unreadable };
      }
      return { ok: true, data: this.data === null ? null : JSON.parse(JSON.stringify(this.data)) };
    },
    async save(data) {
      if (slow > 0) await new Promise((resolve) => timers.setTimeout(resolve, slow));
      if (this.failing) {
        throw new Error('EROFS');
      }
      this.data = JSON.parse(JSON.stringify(data));
      this.saves += 1;
    },
  };
}

/** The shutoffs kept in /data, at most this many (one per Sonic followed, and some). */
export const MAX_STOPS = 8;
const MAX_METERS = 16;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

function normalizeStops(raw, now) {
  const stops = [];
  for (const s of Array.isArray(raw) ? raw.slice(0, MAX_STOPS) : []) {
    if (!isObject(s) || typeof s.serial !== 'string' || !SERIAL.test(s.serial)) continue;
    if (stops.some((o) => o.serial === s.serial)) continue;
    const port = Number.isInteger(s.port) && s.port >= 1 && s.port <= 65535 ? s.port : undefined;
    const address =
      typeof s.host === 'string' && port
        ? parseAddress(`${s.host.includes(':') ? `[${s.host}]` : s.host}:${port}`)
        : { error: 'invalid' };
    // No valid address (never heard, no device param): kept by serial alone, sent when heard.
    const where = address.error ? {} : { host: address.host, port: address.port };
    const at = Number.isFinite(s.at) && s.at > 0 ? Math.min(s.at, now) : now;
    const name = typeof s.name === 'string' ? s.name.replace(CONTROL, ' ').slice(0, 60) : '';
    stops.push({ serial: s.serial, ...where, name, at });
  }
  return stops;
}

function normalizeMeters(raw) {
  const meters = {};
  if (!isObject(raw)) return meters;
  for (const [serial, value] of Object.entries(raw).slice(0, MAX_METERS)) {
    if (
      SERIAL.test(serial) &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= LIMITS.meterLiters
    ) {
      meters[serial] = value;
    }
  }
  return meters;
}

/** The persisted state, repaired: `{ stops: [...], meters: { serial: litres } }`. */
export function normalizeMemory(raw, now = Date.now()) {
  return {
    stops: normalizeStops(isObject(raw) && Object.hasOwn(raw, 'stops') ? raw.stops : [], now),
    meters: normalizeMeters(isObject(raw) && Object.hasOwn(raw, 'meters') ? raw.meters : {}),
  };
}

export const serializeMemory = ({ stops = [], meters = {} }) => ({
  ...(stops.length > 0
    ? {
        stops: stops
          .slice(0, MAX_STOPS)
          .map(({ serial, host, port, name, at }) => ({ serial, host, port, name, at })),
      }
    : {}),
  ...(Object.keys(meters).length > 0
    ? { meters: Object.fromEntries(Object.entries(meters).slice(0, MAX_METERS)) }
    : {}),
});
