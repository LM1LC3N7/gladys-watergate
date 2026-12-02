// -----------------------------------------------------------------------------
// The configuration: the manifest `config_schema` values, normalized so the
// rest of the code never deals with strings typed in a form. The Sonic local
// API has no credentials: nothing secret is configured.
// -----------------------------------------------------------------------------

import { LIMITS, SECOND, TIMINGS } from './constants.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). */
export const DEFAULT_CONFIG = {
  addresses: '',
  poll_interval: TIMINGS.pollDefault / SECOND,
  // Shutting the water off is protective: never behind an option. Turning it
  // on stays off until the user allows it.
  allow_water_open: false,
  language: 'fr',
};

/** The keys without a default in the manifest (none: no secret here). */
export const NO_MANIFEST_DEFAULT = [];

/** Only `true` (or the text "true") allows: anything else, missing included, refuses. */
export const strictTrue = (value) => value === true || value === 'true';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOSTNAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * One Sonic address: "192.168.1.30", "192.168.1.30:80", "sonic.lan" or
 * "http://192.168.1.30". Plain HTTP only (the local API has no TLS).
 * @returns {{ host: string, port: number, label: string } | { error: string }}
 */
export function parseAddress(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') return { error: 'empty' };
  if (text.length > 300 || CONTROL.test(text)) return { error: 'invalid' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { error: 'invalid' };
  }
  if (url.protocol !== 'http:' || !url.hostname) return { error: 'invalid' };
  if (url.username || url.password) return { error: 'invalid' };
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return { error: 'invalid' };
  const host = url.hostname;
  if (host.startsWith('[')) {
    // IPv6: a literal address, never "any" nor multicast.
    const inner = host.slice(1, -1).toLowerCase();
    if (inner === '::' || inner.startsWith('ff')) return { error: 'invalid' };
  } else {
    const v4 = IPV4.exec(host);
    if (v4) {
      const bytes = v4.slice(1).map(Number);
      if (bytes.some((b) => b > 255)) return { error: 'invalid' };
      // Never "any", broadcast nor multicast.
      if (bytes[0] === 0 || bytes[0] >= 224) return { error: 'invalid' };
    } else if (!HOSTNAME.test(host) || /^\d+$/.test(host.split('.').pop())) {
      return { error: 'invalid' };
    }
  }
  const port = url.port ? Number(url.port) : 80;
  return {
    host: host.replace(/^\[(.*)\]$/, '$1'),
    port,
    /** host[:port]: nothing secret, so it may be logged and shown. */
    label: url.port ? `${host}:${port}` : host,
  };
}

/** The addresses typed (comma, semicolon, space or line separated), at most LIMITS.devices. */
export function parseAddresses(raw) {
  const parts = (typeof raw === 'string' ? raw : '').split(/[\s,;]+/).filter((p) => p !== '');
  if (parts.length === 0) return { error: 'addresses:empty' };
  if (parts.length > LIMITS.devices) return { error: 'addresses:too-many' };
  const targets = [];
  for (const part of parts) {
    const parsed = parseAddress(part);
    if (parsed.error) return { error: `addresses:${parsed.error}` };
    if (!targets.some((t) => t.label === parsed.label)) targets.push(parsed);
  }
  return { targets };
}

/** The read interval: whole seconds within the bounds, else the default. */
export function parseInterval(raw) {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (!Number.isInteger(n)) return TIMINGS.pollDefault;
  return Math.min(TIMINGS.pollMax, Math.max(TIMINGS.pollMin, n * SECOND));
}

export function normalizeConfig(raw = {}) {
  const c = { ...DEFAULT_CONFIG };
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (Object.hasOwn(c, key) && value !== null && value !== undefined) {
      c[key] = value;
    }
  }
  const parsed = parseAddresses(c.addresses);
  return {
    /** Why the configuration cannot be used (shown in the status), else undefined. */
    problem: parsed.error,
    targets: parsed.targets ?? [],
    interval: parseInterval(c.poll_interval),
    allowWaterOpen: strictTrue(c.allow_water_open),
    language: c.language === 'en' ? 'en' : 'fr',
  };
}

/** What restarts the reads (compared in memory only). */
export const readKey = (config) =>
  JSON.stringify([config.problem ?? null, config.targets.map((t) => t.label), config.interval]);
