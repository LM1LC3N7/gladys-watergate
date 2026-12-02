// -----------------------------------------------------------------------------
// Protocol, keys, timings and limits.
//
// Watergate Sonic local API ("Sonic local API" 2026.1.0, the official OpenAPI
// description published by Watergate at docs.watergate.ai): plain HTTP on the
// local network, port 80, no authentication. The local API is a paid licence
// sold by Watergate: without it, the Sonic does not answer these routes.
//   GET  /api/sonic/                    device state (valve, serial, water meter)
//   GET  /api/sonic/valve               valve state
//   PUT  /api/sonic/valve               {"state":"close"|"open"} -> 204
//   GET  /api/sonic/telemetry           flow (ml/min), pressure (mbar), temperature (°C)
//   GET  /api/sonic/power               power supply
//   GET  /api/sonic/auto-shut-off       auto shut-off settings (200 or 204)
//   GET  /api/sonic/auto-shut-off/report the last auto shut-off (200 or 204)
// The other routes (network, webhook, reboot, buzzer, auto shut-off changes)
// are never called: this module only reads, and moves the valve.
// -----------------------------------------------------------------------------

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** The vendor media types of the spec (each route answers its own). */
export const MEDIA = {
  STATE: [
    'application/vnd.wtg.local.device-state.v3+json',
    'application/vnd.wtg.local.device-state.v2+json;q=0.9',
    'application/vnd.wtg.local.device-state.v1+json;q=0.8',
    'application/json;q=0.5',
  ].join(', '),
  VALVE_CHANGE: 'application/vnd.wtg.local.valve-change.v1+json',
  TELEMETRY: 'application/vnd.wtg.local.telemetry.v1+json, application/json;q=0.5',
  POWER: 'application/vnd.wtg.local.power.v1+json, application/json;q=0.5',
  AUTO_SHUT_OFF: 'application/vnd.wtg.local.auto-shut-off.v1+json, application/json;q=0.5',
  REPORT: 'application/vnd.wtg.local.auto-shut-off.report.v1+json, application/json;q=0.5',
};

export const PATHS = {
  STATE: '/api/sonic/',
  VALVE: '/api/sonic/valve',
  TELEMETRY: '/api/sonic/telemetry',
  POWER: '/api/sonic/power',
  AUTO_SHUT_OFF: '/api/sonic/auto-shut-off',
  REPORT: '/api/sonic/auto-shut-off/report',
};

/** The valve states of the spec. */
export const VALVE_STATES = ['open', 'closed', 'opening', 'closing', 'unknown'];

/** The external id type of every Sonic (frozen: it keys the devices of the users). */
export const EXTERNAL_ID_TYPE = 'watergate';

/** The feature keys (frozen). */
export const FEATURES = {
  VALVE: 'valve',
  WATER_CLOSE: 'water-close',
  WATER_OPEN: 'water-open',
  WATER_FLOWING: 'water-flowing',
  FLOW: 'flow',
  PRESSURE: 'pressure',
  TEMPERATURE: 'temperature',
  VOLUME: 'volume',
  EVENT_VOLUME: 'event-volume',
  ON_BATTERY: 'on-battery',
  AUTO_SHUT_OFF: 'auto-shut-off',
  AUTO_SHUT_OFF_VOLUME: 'auto-shut-off-volume',
  AUTO_SHUT_OFF_DURATION: 'auto-shut-off-duration',
  AUTO_SHUT_OFF_TRIGGERED: 'auto-shut-off-triggered',
};

/** A button pushed in Gladys (`button/push`) sends 1. */
export const PRESSED = 1;

/** Keys of the configuration screen buttons. */
export const ACTIONS = {
  TEST_CONNECTION: 'test_connection',
};

export const LIMITS = {
  /** Sonics followed (one address each). */
  devices: 4,
  /** The largest answer read from a Sonic (its answers are under 1 KB). */
  responseBytes: 16 * 1024,
  /** Characters kept of a serial number, a firmware version. */
  serial: 64,
  firmware: 40,
  /** Gladys accepts 300 states a minute; 100 per request. */
  statesPerMinute: 300,
  statesPerRequest: 100,
  /** Bytes of /data/watergate-state.json. */
  stateFile: 8192,
  /** Flow beyond this (ml/min) is not a reading (a DN32 pipe passes far less). */
  flowMlPerMin: 1_000_000,
  /** Pressure beyond this (mbar) is not a reading. */
  pressureMbar: 25_000,
  /** The water meter beyond this (L) is not a reading. */
  meterLiters: 2_000_000_000,
};

export const TIMINGS = {
  /** Default and bounds of the read interval (configuration, seconds there). */
  pollDefault: 30 * SECOND,
  pollMin: 10 * SECOND,
  pollMax: 10 * MINUTE,
  /** A read request: the whole answer within this, and never 1 s without a byte (stop path). */
  readTimeout: 5 * SECOND,
  /** A valve change request: answered within this (else: sent, without confirmation). */
  writeTimeout: 2500,
  /** A read in flight is cut by a shutoff; the socket closed within this before it leaves. */
  abortWait: 300,
  /** A command clicked is answered to Gladys by then (Gladys gives up at 5 s). */
  commandAnswerBy: 3500,
  /** A turn-on still waiting its turn this long after its click is never sent. */
  commandSendBy: 2000,
  /** After a valve change, read again every this long while answering Gladys. */
  confirmEvery: 700,
  /** Then followed in the background at these delays after the send (status). */
  followUps: [5 * SECOND, 20 * SECOND],
  /** A shutoff kept: read back this long after each send, sent again if not closed. */
  stopCheck: 20 * SECOND,
  /** Sent again at most this many times (a new budget at each click and restart), */
  stopResends: 3,
  /** then held: sent again this often until seen closed or a turn-on leaves after it. */
  stopHeldEvery: 10 * MINUTE,
  /** A shutoff never seen closed is given up this long after it first left in this process (monotonic). */
  stopExpiry: 24 * HOUR,
  /** A turn-on is refused this long after a shutoff of the same Sonic left. */
  stopWindow: 20 * SECOND,
  /** A Sonic answering 5xx: its reads paused this long, doubled up to the max. */
  pauseMin: MINUTE,
  pauseMax: HOUR,
  /** `getConfig()` failed: tried again this much later, forever. */
  configRetry: 30 * SECOND,
  /** /data unreadable: read again this much later, forever. */
  storeRetry: 10 * SECOND,
  /** A save of /data waits this long at most. */
  saveWait: 2 * SECOND,
  /** The water meter floor is written to /data at most this often (and at shutdown). */
  meterSaveEvery: 10 * MINUTE,
  /** Publications to Gladys: flushed every second, unchanged values every 30 min. */
  flushInterval: SECOND,
  stateHeartbeat: 30 * MINUTE,
  /** A value left waiting for Gladys longer than this is never sent as current. */
  freshFor: 2 * MINUTE,
  /** The "Test the connection" button acts at most this often. */
  testEvery: 10 * SECOND,
  /** The status is sent at most this often when only counters change. */
  statusEvery: 5 * SECOND,
};
