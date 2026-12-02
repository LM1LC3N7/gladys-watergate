// -----------------------------------------------------------------------------
// The integration: the Sonics of the configuration read over their local
// HTTP API every `poll_interval`; each turned into a Gladys device (Discovery
// tab) keyed by its serial number; its states sent within the Gladys rate
// limit; the valve commands; the status and the "Test the connection"
// button. index.js only wires the SDK handlers (src/handlers.js).
//
// One request at a time per Sonic (src/sonic.js: one connection each, never
// a pipeline), granted by priority: a shutoff first (it cuts a read in
// flight, and waits only for a valve change already on the wire, bounded
// by its 2.5 s timeout), then its read-backs and the turn-on, then the
// periodic reads. A Sonic answering 5xx pauses its reads (60 s, doubled up
// to 1 h), never a shutoff. A Sonic in error never holds back the others.
//
// Commands (never a switch):
//   - shutting the water off is the stop of this module: behind no option,
//     no read before it leaves, no pause, no configuration (a shutoff kept
//     in /data leaves at boot from the address saved with it). It cancels
//     the turn-on still waiting for this Sonic (nothing clicked before a
//     shutoff leaves after it). It is kept, in memory and in /data, until a
//     read of the same Sonic made after it left shows the valve closed; read
//     back while answering Gladys, then 20 s after each send, and sent again
//     when not closed: 3 times, then every 10 min (held); given up 24 h
//     after its first send in this process (monotonic clock), or when the
//     device is deleted in Gladys. A failed save of /data never holds it
//     back;
//   - turning the water on (`allow_water_open`) is refused unless the
//     configuration allows it, checked at the click and again right before
//     the request; refused while a shutoff of the same Sonic is kept; decided
//     on a read made after the click (same serial, valve closed); sent within
//     2 s of the click or never; confirmed only by a later read showing it
//     open. Gladys is answered by 3.5 s: done, sent without confirmation, or
//     refused with "Nothing sent"; the effect is still followed 5 s and 20 s
//     after, in the status.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { normalizeConfig, parseAddress, readKey } from './config.js';
import { MEDIA, PATHS, PRESSED, TIMINGS } from './constants.js';
import { buildDevice, commandOf, deviceIds, parseExternalId, statesOf } from './devices.js';
import { C, T, TEST, word } from './i18n.js';
import { StatePublisher } from './publisher.js';
import {
  mlPerMinToCubicMetersPerHour,
  mlToLiters,
  parseAutoShutOff,
  parsePower,
  parseReport,
  parseState,
  parseTelemetry,
  sonicRequest,
} from './sonic.js';
import { MAX_STOPS, fileStore, normalizeMemory, serializeMemory } from './store.js';

/** Request priorities on one Sonic (higher first). */
export const PRIORITY = { STOP: 3, COMMAND: 2, READ: 1 };

const join = (a, b) => ({ en: `${a.en}${b.en}`, fr: `${a.fr}${b.fr}` });

export class WatergateApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'watergate' }),
    store = fileStore(),
    request = sonicRequest,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.request = request;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.publisher = new StatePublisher({ gladys, logger, now: monotonic, timers });

    this.generation = 0;
    this.started = false;
    this.closed = false;
    this.config = normalizeConfig({});
    this.key = undefined;
    /** /data: 'unread' | 'ok' | 'io' | 'invalid'. */
    this.memoryState = 'unread';
    this.memory = { stops: [], meters: {} };
    this.reading = undefined;
    this.storeTimer = undefined;
    this.configTimer = undefined;
    this.meterSavedAt = -Infinity;

    /** Every Sonic address used (configured, or only known from a shutoff): label -> target. */
    this.targets = new Map();
    /** The configured addresses, in order. */
    this.polled = [];
    /** serial -> the target where it was last heard. */
    this.bySerial = new Map();

    /** The shutoffs kept: serial -> stop. */
    this.stops = new Map();
    /** Shutoffs clicked, by serial: a turn-on waiting its turn is cancelled by a newer one. */
    this.stopSeq = new Map();
    this.givenUp = [];
    this.lanes = new Map();
    this.lastCommand = undefined;
    this.commandSeq = 0;

    this.timersById = {};
    this.stopTimers = new Map();
    /** One-off timers (waits, follow-ups): cleared at shutdown. */
    this.loose = new Set();
    this.waking = new Set();
    /** The requests in flight (awaited, bounded, at shutdown: no timer left behind). */
    this.inflight = new Set();
    this.statusKey = undefined;
    this.statusAt = -Infinity;
    this.lastTestAt = -Infinity;
  }

  // --- Timers ------------------------------------------------------------------

  /** A timer of the current configuration (cancelled by a new one). */
  later(name, delay, fn) {
    this.timers.clearTimeout(this.timersById[name]);
    const generation = this.generation;
    this.timersById[name] = this.timers.setTimeout(() => {
      this.timersById[name] = undefined;
      if (generation === this.generation && !this.closed) {
        Promise.resolve()
          .then(fn)
          .catch((err) => this.logger.error(`${name} failed: ${err.message}`));
      }
    }, delay);
  }

  /** A one-off timer, cleared at shutdown (its callback then never runs). */
  after(ms, fn) {
    const id = this.timers.setTimeout(
      () => {
        this.loose.delete(id);
        if (!this.closed) fn();
      },
      Math.max(0, ms),
    );
    this.loose.add(id);
    return id;
  }

  clearTimers() {
    for (const id of Object.values(this.timersById)) {
      this.timers.clearTimeout(id);
    }
    this.timersById = {};
  }

  // --- /data -------------------------------------------------------------------

  /** Boot: /data read once, then again every 10 s while it cannot be. */
  boot() {
    return this.readStore();
  }

  readStore() {
    if (!this.reading) {
      this.reading = this.loadStore().finally(() => {
        this.reading = undefined;
      });
    }
    return this.reading;
  }

  async loadStore() {
    if (this.closed || this.memoryState === 'ok') return;
    let result;
    try {
      result = await this.store.load();
    } catch {
      result = { ok: false, reason: 'io' };
    }
    if (this.closed || this.memoryState === 'ok') return;
    if (result?.ok) {
      this.memory = normalizeMemory(result.data, this.now());
      this.memoryState = 'ok';
      this.restoreStops();
      if (this.started) await this.statusNow();
      return;
    }
    this.memoryState = result?.reason === 'invalid' ? 'invalid' : 'io';
    this.logger.warn(`/data/watergate-state.json cannot be read (${this.memoryState})`);
    if (this.started) await this.statusNow();
    // An I/O error may pass; a file that is not ours waits for the test button.
    if (this.memoryState === 'io') {
      this.timers.clearTimeout(this.storeTimer);
      this.storeTimer = this.timers.setTimeout(() => {
        this.storeTimer = undefined;
        this.readStore().catch(() => {});
      }, TIMINGS.storeRetry);
    }
  }

  async saveMemory() {
    if (this.memoryState !== 'ok') {
      // Never written over a file that could not be read.
      return false;
    }
    this.memory.stops = [...this.stops.values()].slice(0, MAX_STOPS);
    let timer;
    try {
      await Promise.race([
        this.store.save(serializeMemory(this.memory)),
        new Promise((_, reject) => {
          timer = this.timers.setTimeout(() => reject(new Error('timed out')), TIMINGS.saveWait);
        }),
      ]);
      return true;
    } catch (err) {
      this.logger.warn(`Saving /data/watergate-state.json failed: ${err.message}`);
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Configuration -----------------------------------------------------------

  /**
   * Gladys connected (again): the configuration read, retried every 30 s
   * while it cannot be; then the status and the Discovery sent again.
   */
  async onConnected(getConfig) {
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (this.closed) return;
      this.logger.warn(`Reading the configuration failed: ${err.message}`);
      if (!this.started) {
        await this.sendStatus(false, T.noConfig);
      }
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = undefined;
        this.onConnected(getConfig).catch((e) => this.logger.error(`Start failed: ${e.message}`));
      }, TIMINGS.configRetry);
      return;
    }
    if (this.closed) return;
    this.gladys.forgetPublishedStates?.();
    const next = normalizeConfig(raw);
    if (!this.started || readKey(next) !== this.key) {
      await this.start(raw);
    } else {
      this.config = next;
      this.statusKey = undefined;
      await this.statusNow();
    }
    this.later('discovery', 0, () => this.publishDiscovery());
  }

  async configUpdated(raw) {
    const next = normalizeConfig(raw);
    if (this.started && readKey(next) === this.key) {
      // The option and the language: no new read.
      this.config = next;
      await this.statusNow();
      return;
    }
    await this.start(raw);
  }

  async start(raw = {}) {
    this.generation += 1;
    this.clearTimers();
    this.started = true;
    this.config = normalizeConfig(raw);
    this.key = readKey(this.config);
    for (const target of this.targets.values()) {
      target.polled = false;
      target.abortRead();
    }
    this.polled = this.config.targets.map((t) => this.targetFor(t));
    for (const target of this.polled) {
      target.polled = true;
      target.error = undefined;
      target.pauseUntil = -Infinity;
      target.pauseFor = 0;
    }
    if (this.config.problem) {
      this.publisher.stop();
      await this.statusNow();
      return;
    }
    this.publisher.start();
    this.polled.forEach((target, i) => {
      // Spread a little: several Sonics are not read in the same instant.
      this.later(`read:${target.label}`, i * 500, () => this.poll(target));
    });
    await this.statusNow();
  }

  // --- Targets and the request queue --------------------------------------------

  /** The target of an address (created once, kept: a shutoff may use it). */
  targetFor({ host, port, label }) {
    let target = this.targets.get(label);
    if (target) return target;
    target = {
      label,
      host,
      port,
      polled: false,
      serial: undefined,
      firmware: undefined,
      duplicate: undefined,
      /** key -> { value, at } of the last reads. */
      values: new Map(),
      valve: undefined,
      lastOk: -Infinity,
      lastTry: -Infinity,
      error: undefined,
      pauseUntil: -Infinity,
      pauseFor: 0,
      meterDown: false,
      queue: [],
      session: undefined,
      abortRead: () => {
        const s = target.session;
        if (s?.current?.abortable) s.current.controller.abort();
      },
    };
    this.targets.set(label, target);
    return target;
  }

  /** A turn on the Sonic of `target`, by priority; resolves a session `{ request, release }`. */
  acquire(target, priority) {
    return new Promise((resolve) => {
      target.queue.push({ priority, resolve });
      target.queue.sort((a, b) => b.priority - a.priority);
      if (priority === PRIORITY.STOP) {
        // A shutoff never waits for a read (cut, it counts as no answer).
        target.abortRead();
      }
      this.pump(target);
    });
  }

  pump(target) {
    if (target.session || target.queue.length === 0) return;
    const { priority, resolve } = target.queue.shift();
    const session = {
      priority,
      current: undefined,
      released: false,
      /** One request; `abortable` (a read): a shutoff may cut it. */
      request: (opts, { abortable = true } = {}) => {
        const controller = new AbortController();
        session.current = { controller, abortable };
        if (abortable && priority < PRIORITY.STOP && target.queue[0]?.priority === PRIORITY.STOP) {
          controller.abort();
        }
        target.lastTry = this.monotonic();
        const pending = this.request(
          { host: target.host, port: target.port },
          { ...opts, signal: controller.signal, timers: this.timers },
        ).finally(() => {
          session.current = undefined;
          this.inflight.delete(pending);
        });
        this.inflight.add(pending);
        return pending;
      },
      release: () => {
        if (session.released) return;
        session.released = true;
        target.session = undefined;
        this.pump(target);
      },
    };
    target.session = session;
    resolve(session);
  }

  /** One GET in its own turn: `{ status, json }`, or throws. */
  async get(
    target,
    path,
    accept,
    { priority = PRIORITY.READ, timeout = TIMINGS.readTimeout } = {},
  ) {
    const session = await this.acquire(target, priority);
    try {
      if (this.closed) throw new Error('closed');
      return await session.request({ method: 'GET', path, accept, timeout });
    } finally {
      session.release();
    }
  }

  // --- Reads -------------------------------------------------------------------

  /** The periodic read of one configured Sonic, then the next one scheduled. */
  async poll(target) {
    if (!target.polled || this.closed) return;
    const generation = this.generation;
    const mono = this.monotonic();
    if (mono < target.pauseUntil) {
      this.later(`read:${target.label}`, target.pauseUntil - mono, () => this.poll(target));
      return;
    }
    try {
      await this.readAll(target);
    } finally {
      if (generation === this.generation && target.polled && !this.closed) {
        const wait = Math.max(this.config.interval, target.pauseUntil - this.monotonic());
        this.later(`read:${target.label}`, wait, () => this.poll(target));
        this.statusSoon();
      }
    }
  }

  async readAll(target) {
    const state = await this.readState(target);
    if (!state) return;
    // The secondary routes: each on its own, a failure never blocks the rest.
    const changed = new Set();
    const at = this.monotonic();
    const put = (key, value) => {
      if (value === undefined) {
        target.values.delete(key);
      } else {
        target.values.set(key, { value, at });
        changed.add(key);
      }
    };
    const secondary = async (path, accept, read) => {
      try {
        const { status, json } = await this.get(target, path, accept);
        if (status >= 200 && status < 300) read(status, json);
      } catch {
        // Unknown this round (the main state was read): nothing published for it.
      }
    };
    await secondary(PATHS.TELEMETRY, MEDIA.TELEMETRY, (_status, json) => {
      const t = parseTelemetry(json);
      if (!t) return;
      put('flow', t.flow === undefined ? undefined : mlPerMinToCubicMetersPerHour(t.flow));
      put('pressure', t.pressure);
      put('temperature', t.temperature);
      put('eventVolume', t.eventVolume === undefined ? undefined : mlToLiters(t.eventVolume));
    });
    await secondary(PATHS.POWER, MEDIA.POWER, (_status, json) => {
      put('onBattery', parsePower(json)?.onBattery);
    });
    await secondary(PATHS.AUTO_SHUT_OFF, MEDIA.AUTO_SHUT_OFF, (status, json) => {
      const a = parseAutoShutOff(status, json);
      put('asoEnabled', a.enabled);
      put('asoVolume', a.volume);
      put('asoDuration', a.duration);
    });
    await secondary(PATHS.REPORT, MEDIA.REPORT, (status, json) => {
      const r = parseReport(status, json);
      if (!r) return;
      // A report of an auto shut-off while the valve is not open: water cut for a suspected leak.
      const valve = target.valve;
      if (!r.present) put('triggered', 0);
      else if (valve === 'open' || valve === 'opening') put('triggered', 0);
      else if (valve === 'closed' || valve === 'closing') put('triggered', 1);
      else put('triggered', undefined);
    });
    if (target.serial && this.bySerial.get(target.serial) === target && !target.duplicate) {
      this.publishStates(target, changed);
    }
  }

  /**
   * GET /api/sonic/: the identity and the valve. A failure is the state of
   * the target (5xx: reads paused). Returns the parsed state or undefined.
   */
  async readState(target, options) {
    let answer;
    try {
      answer = await this.get(target, PATHS.STATE, MEDIA.STATE, options);
    } catch (err) {
      if (err.code === 'ABORTED') return undefined;
      target.error = err.code === 'TIMEOUT' ? 'no answer' : err.message;
      return undefined;
    }
    if (answer.status >= 500) {
      target.pauseFor = Math.min(TIMINGS.pauseMax, Math.max(TIMINGS.pauseMin, target.pauseFor * 2));
      target.pauseUntil = this.monotonic() + target.pauseFor;
      target.error = `HTTP ${answer.status}`;
      return undefined;
    }
    if (answer.status === 404 || answer.status === 401 || answer.status === 403) {
      // The local API answers 404 to what it does not know: no licence, or not a Sonic.
      target.error = 'no-api';
      return undefined;
    }
    const state = answer.status === 200 ? parseState(answer.json) : undefined;
    if (!state) {
      target.error = 'not-sonic';
      return undefined;
    }
    target.pauseFor = 0;
    target.pauseUntil = -Infinity;
    this.learn(target, state);
    return state;
  }

  /** What a device state says of the identity and the valve of a target. */
  learn(target, state) {
    if (!state.serial) {
      // Unreadable identity: never taken for another Sonic, nothing published.
      target.error = 'no-serial';
      return;
    }
    if (target.serial && target.serial !== state.serial) {
      // Another Sonic now answers at this address (positive proof: its serial).
      this.logger.info(`${target.label}: now Sonic ${state.serial} (was ${target.serial})`);
      if (this.bySerial.get(target.serial) === target) this.bySerial.delete(target.serial);
      target.values.clear();
      target.meterDown = false;
    }
    target.serial = state.serial;
    target.firmware = state.firmware;
    const elsewhere = this.bySerial.get(state.serial);
    if (
      elsewhere &&
      elsewhere !== target &&
      elsewhere.polled &&
      elsewhere.serial === state.serial
    ) {
      // The same Sonic at two addresses: the first one is kept.
      target.duplicate = elsewhere.label;
      target.error = undefined;
      target.lastOk = this.monotonic();
      return;
    }
    target.duplicate = undefined;
    const isNew = !this.bySerial.has(state.serial);
    this.bySerial.set(state.serial, target);
    target.error = undefined;
    target.lastOk = this.monotonic();
    target.valve = state.valve;
    const at = this.monotonic();
    const changed = new Set();
    const put = (key, value) => {
      if (value === undefined) {
        target.values.delete(key);
      } else {
        target.values.set(key, { value, at });
        changed.add(key);
      }
    };
    put('valve', state.valve === 'open' ? 1 : state.valve === 'closed' ? 0 : undefined);
    put('flowing', state.flowing);
    put('meter', this.meterValue(target, state.serial, state.meter));
    this.publishStates(target, changed);
    const stop = this.stops.get(state.serial);
    if (stop && stop.sends === 0 && !stop.inFlight) {
      // A shutoff kept without a known address: it leaves now that the Sonic is heard.
      this.fireStop(stop).catch(() => {});
    }
    if (isNew) this.later('discovery', 0, () => this.publishDiscovery());
  }

  /** The water meter, never below the highest published (lifetime counter). */
  meterValue(target, serial, liters) {
    if (liters === undefined) return undefined;
    if (this.memoryState !== 'ok') return undefined;
    const floor = this.memory.meters[serial];
    if (floor !== undefined && liters < floor) {
      if (!target.meterDown) {
        this.logger.warn(
          `Sonic ${serial}: water meter went down (${liters} L < ${floor} L), not published`,
        );
      }
      target.meterDown = true;
      return undefined;
    }
    target.meterDown = false;
    if (floor !== liters) {
      this.memory.meters[serial] = liters;
      const mono = this.monotonic();
      if (floor === undefined || mono - this.meterSavedAt >= TIMINGS.meterSaveEvery) {
        this.meterSavedAt = mono;
        this.saveMemory().catch(() => {});
      }
    }
    return liters;
  }

  publishStates(target, keys, maxAge = Infinity) {
    if (!target.serial || !this.createdDevice(target.serial)) return;
    const mono = this.monotonic();
    const values = new Map();
    for (const [key, { value, at }] of target.values) {
      if (mono - at <= maxAge) values.set(key, value);
    }
    for (const { device_feature_external_id: id, ...state } of statesOf(
      this.gladys,
      target.serial,
      values,
      keys,
    )) {
      this.publisher.push(id, state);
    }
  }

  createdDevice(serial) {
    const id = deviceIds(this.gladys, serial).device;
    return (this.gladys.devices ?? []).find((d) => d?.external_id === id);
  }

  // --- Gladys devices ----------------------------------------------------------

  async scan() {
    // Never a read sooner than the interval: what was read is published.
    await this.publishDiscovery();
  }

  async publishDiscovery() {
    if (this.closed) return;
    const devices = [];
    for (const [serial, target] of this.bySerial) {
      if (!target.polled) continue;
      devices.push(
        buildDevice(
          this.gladys,
          { serial, firmware: target.firmware, address: target.label },
          this.config.language,
        ),
      );
    }
    try {
      await this.gladys.publishDiscoveredDevices(devices);
    } catch (err) {
      this.logger.warn(`Publishing the discovered devices failed: ${err.message}`);
    }
  }

  /** A device created (or updated): its values read in the last 2 minutes, never older. */
  deviceCreated(device) {
    const parsed = parseExternalId(device?.external_id);
    const target = parsed && this.bySerial.get(parsed.serial);
    if (target && !parsed.key) {
      this.publishStates(target, new Set(target.values.keys()), TIMINGS.freshFor);
    }
  }

  deviceDeleted(device) {
    if (typeof device?.external_id === 'string') {
      this.publisher.forget(device.external_id);
    }
    // Deleting the device gives up its shutoff (the user's way out of a held one).
    const parsed = parseExternalId(device?.external_id);
    const stop = parsed && !parsed.key && this.stops.get(parsed.serial);
    if (stop) this.liftStop(stop, 'given up: the device was deleted in Gladys');
  }

  // --- Commands ----------------------------------------------------------------

  async setValue(device, feature, value) {
    const clickAt = this.monotonic();
    const outcome = await this.decide(device, feature, value, clickAt);
    this.setLast(outcome.text, outcome.seq);
    // Never awaited: the answer to Gladys does not wait for the status.
    this.statusNow().catch(() => {});
    if (!outcome.ok) {
      throw new Error(word(outcome.text, this.config.language));
    }
    return word(outcome.text, this.config.language);
  }

  async decide(device, feature, value, clickAt) {
    const parsed = parseExternalId(feature?.external_id);
    if (!parsed?.key) {
      return { ok: false, text: C.unknownFeature };
    }
    const name =
      typeof device?.name === 'string' && device.name.trim()
        ? device.name.trim().slice(0, 60)
        : parsed.serial;
    const command = commandOf(parsed.key);
    if (!command) {
      return { ok: false, text: C.unknownFeature };
    }
    if (value !== PRESSED) {
      return { ok: false, text: C.badValue(name) };
    }
    const job = { serial: parsed.serial, name, command, clickAt, device };
    if (command === 'close') {
      // The stop: no option, nothing read before it leaves.
      return this.clickClose(job);
    }
    if (!this.config.allowWaterOpen) {
      return { ok: false, text: C.notAllowed(name) };
    }
    return this.enqueue(job);
  }

  /** Where a shutoff goes: where its Sonic was last heard, else saved, else the device's param. */
  stopAddress(stop, device) {
    const live = this.bySerial.get(stop.serial);
    if (live) return { host: live.host, port: live.port, label: live.label };
    if (stop.host) {
      return { host: stop.host, port: stop.port, label: this.labelOf(stop.host, stop.port) };
    }
    const params = (device ?? this.createdDevice(stop.serial))?.params;
    const param = (Array.isArray(params) ? params : []).find((p) => p?.name === 'address')?.value;
    const parsed = typeof param === 'string' ? parseAddress(param) : { error: 'none' };
    return parsed.error ? undefined : parsed;
  }

  labelOf(host, port) {
    const h = host.includes(':') ? `[${host}]` : host;
    return port === 80 ? h : `${h}:${port}`;
  }

  /**
   * The shutoff clicked: kept (memory, /data without waiting), the turn-on
   * of the Sonic still waiting its turn cancelled, sent now. Answered by
   * 3.5 s; never refused.
   */
  async clickClose(job) {
    this.stopSeq.set(job.serial, (this.stopSeq.get(job.serial) ?? 0) + 1);
    this.commandSeq += 1;
    const seq = this.commandSeq;
    let stop = this.stops.get(job.serial);
    if (!stop) {
      stop = { serial: job.serial, sends: 0, lastSent: -Infinity, firstSent: undefined };
      this.stops.set(job.serial, stop);
    }
    this.givenUp = this.givenUp.filter((n) => n !== job.name);
    const address = this.stopAddress(stop, job.device);
    Object.assign(stop, {
      name: job.name,
      at: this.now(),
      budget: TIMINGS.stopResends,
      held: false,
      seq,
      ...(address ? { host: address.host, port: address.port } : {}),
    });
    // Never awaited: a slow or failing /data never holds the shutoff back.
    this.saveMemory().catch(() => {});
    if (!address) {
      // Never heard and no address: it leaves as soon as the Sonic is read.
      return { ok: true, text: C.closeNoAddress(job.name), seq };
    }
    // Gladys is answered by 3.5 s even when the shutoff waits for a turn-on on the wire.
    const answerBy = job.clickAt + TIMINGS.commandAnswerBy;
    let timer;
    const written = await Promise.race([
      this.fireStop(stop),
      new Promise((resolve) => {
        timer = this.after(answerBy - 300 - this.monotonic(), () => resolve('late'));
      }),
    ]).finally(() => {
      this.timers.clearTimeout(timer);
      this.loose.delete(timer);
    });
    if (written === 'error' || written === 'refused') {
      return { ok: true, text: C.closeKept(job.name), seq };
    }
    if (written === 'late') {
      return { ok: true, text: C.closeSentKept(job.name), seq };
    }
    // Read back until the answer is due (each read made after the shutoff left).
    const closed = await this.readBackStop(stop, answerBy);
    if (closed) {
      this.liftStop(stop, 'confirmed');
      return { ok: true, text: C.confirmed(job.name), seq };
    }
    return { ok: true, text: C.closeSentKept(job.name), seq };
  }

  /** Reads the Sonic of a shutoff until `deadline` (monotonic): true when seen closed. */
  async readBackStop(stop, deadline) {
    while (this.monotonic() < deadline && this.stops.get(stop.serial) === stop && !this.closed) {
      await this.pause(Math.min(TIMINGS.confirmEvery, deadline - this.monotonic()));
      const left = deadline - this.monotonic();
      if (left < 200 || this.stops.get(stop.serial) !== stop) break;
      if ((await this.readValve(stop, left)) === 'closed') return true;
    }
    return false;
  }

  /** One read of the Sonic of a shutoff: its valve state, only if it is the same Sonic. */
  async readValve(stop, timeout = TIMINGS.readTimeout) {
    const address = this.stopAddress(stop);
    if (!address) return undefined;
    const target = this.targetFor(address);
    const state = await this.readState(target, {
      priority: PRIORITY.COMMAND,
      timeout: Math.min(TIMINGS.readTimeout, timeout),
    });
    if (!state || state.serial !== stop.serial) return undefined;
    return state.valve;
  }

  /** A wait that also ends at shutdown. */
  pause(ms) {
    return new Promise((resolve) => {
      const id = this.after(ms, resolve);
      this.waking.add(() => {
        this.timers.clearTimeout(id);
        this.loose.delete(id);
        resolve();
      });
    });
  }

  /** The shutoffs read from /data, added to those clicked since the start: sent at once. */
  restoreStops() {
    for (const s of this.memory.stops ?? []) {
      if (this.stops.has(s.serial)) continue;
      const stop = {
        serial: s.serial,
        host: s.host,
        port: s.port,
        name: s.name || s.serial,
        at: s.at,
        budget: TIMINGS.stopResends,
        sends: 0,
        lastSent: -Infinity,
        firstSent: undefined,
        held: false,
        seq: undefined,
      };
      this.stops.set(s.serial, stop);
      this.logger.info(`Shutoff of ${stop.name} kept from before the restart: sent again`);
      this.fireStop(stop).catch(() => {});
    }
    if (this.stops.size > 0) this.saveMemory().catch(() => {});
  }

  /**
   * Sends one shutoff in the first turn of its Sonic (a read in flight cut),
   * and arms its check: 'ok' (2xx), 'refused' (4xx), 'unknown' (may have
   * left: timeout, cut, 5xx) or 'error' (never left).
   */
  async fireStop(stop) {
    const address = this.stopAddress(stop);
    if (!address) return 'error';
    stop.host = address.host;
    stop.port = address.port;
    const target = this.targetFor(address);
    stop.inFlight = true;
    let written;
    const session = await this.acquire(target, PRIORITY.STOP);
    try {
      if (this.stops.get(stop.serial) !== stop || this.closed) return 'error';
      stop.sends += 1;
      stop.lastSent = this.monotonic();
      this.armStopCheck(stop);
      try {
        const { status } = await session.request(
          {
            method: 'PUT',
            path: PATHS.VALVE,
            contentType: MEDIA.VALVE_CHANGE,
            body: { state: 'close' },
            timeout: TIMINGS.writeTimeout,
          },
          { abortable: false },
        );
        written = status >= 200 && status < 300 ? 'ok' : status < 500 ? 'refused' : 'unknown';
      } catch (err) {
        written = err.sent ? 'unknown' : 'error';
      }
    } finally {
      stop.inFlight = false;
      session.release();
    }
    // The 24 h of the give-up count from the first send that may have left, in this process (monotonic).
    if (written !== 'error' && stop.firstSent === undefined) stop.firstSent = stop.lastSent;
    if (written === 'refused') {
      this.logger.warn(`${stop.name}: shutoff refused by the Sonic (${stop.sends})`);
    } else {
      this.logger.info(
        `${stop.name}: shutoff ${written === 'error' ? 'not sent' : 'sent'} (${stop.sends})`,
      );
    }
    return written;
  }

  armStopCheck(stop) {
    const name = stop.serial;
    this.timers.clearTimeout(this.stopTimers.get(name));
    const delay = stop.held ? TIMINGS.stopHeldEvery : TIMINGS.stopCheck;
    this.stopTimers.set(
      name,
      this.timers.setTimeout(() => {
        this.stopTimers.delete(name);
        if (this.closed) return;
        this.checkStop(stop).catch((err) => this.logger.error(`Shutoff check: ${err.message}`));
      }, delay),
    );
  }

  /** The check after a send: read back; closed lifts it, else sent again (budget, then held). */
  async checkStop(stop) {
    if (this.stops.get(stop.serial) !== stop || this.closed) return;
    if (stop.firstSent !== undefined && this.monotonic() - stop.firstSent > TIMINGS.stopExpiry) {
      // Sent at least once, never seen closed in 24 h: given up, said in the status.
      this.givenUp = [stop.name, ...this.givenUp.filter((n) => n !== stop.name)].slice(0, 3);
      this.liftStop(stop, 'given up: not seen closed in 24 h');
      return;
    }
    const valve = await this.readValve(stop);
    if (this.stops.get(stop.serial) !== stop || this.closed) return;
    if (valve === 'closed') {
      this.liftStop(stop, 'confirmed');
      return;
    }
    if (stop.held) {
      this.fireStop(stop).catch(() => {});
    } else if (stop.budget > 0) {
      stop.budget -= 1;
      this.fireStop(stop).catch(() => {});
    } else {
      stop.held = true;
      this.logger.warn(`${stop.name}: shutoff not seen closed, held (sent again every 10 min)`);
      this.armStopCheck(stop);
      this.statusSoon();
    }
  }

  /** The shutoff seen applied, or given up. */
  liftStop(stop, why) {
    if (this.stops.get(stop.serial) !== stop) return;
    this.stops.delete(stop.serial);
    this.timers.clearTimeout(this.stopTimers.get(stop.serial));
    this.stopTimers.delete(stop.serial);
    this.logger.info(`${stop.name}: shutoff ${why}`);
    this.saveMemory().catch(() => {});
    if (why === 'confirmed' && stop.seq !== undefined && this.lastCommand?.seq === stop.seq) {
      this.setLast(C.confirmed(stop.name), stop.seq);
    }
    this.statusSoon();
  }

  /** The turn-on: one at a time per Sonic, answered by 3.5 s after the click. */
  enqueue(job) {
    job.seq = this.stopSeq.get(job.serial) ?? 0;
    const previous = this.lanes.get(job.serial) ?? Promise.resolve();
    const run = previous.then(() => this.runOpen(job));
    const tail = run.catch(() => {});
    this.lanes.set(job.serial, tail);
    tail.then(() => {
      if (this.lanes.get(job.serial) === tail) this.lanes.delete(job.serial);
    });
    let timer;
    const answerBy = new Promise((resolve) => {
      // Only for a command still waiting its turn: one that left answers by itself.
      timer = this.timers.setTimeout(
        () => job.sent || resolve({ ok: false, text: C.late(job.name) }),
        Math.max(0, job.clickAt + TIMINGS.commandAnswerBy - this.monotonic()),
      );
    });
    return Promise.race([run, answerBy]).finally(() => this.timers.clearTimeout(timer));
  }

  /** Nothing sent unless every check passes; the last ones synchronous with the request. */
  async runOpen(job) {
    const tooLate = () => this.monotonic() - job.clickAt > TIMINGS.commandSendBy;
    if (tooLate()) return { ok: false, text: C.late(job.name) };
    // /data not read (yet, or unreadable): a shutoff kept in it is not known, so nothing opens.
    if (this.memoryState !== 'ok') return { ok: false, text: C.memoryUnread(job.name) };
    if (this.stops.has(job.serial)) return { ok: false, text: C.closing(job.name) };
    const target = this.bySerial.get(job.serial);
    if (!target) return { ok: false, text: C.notHeard(job.name) };
    if (this.monotonic() < target.pauseUntil) return { ok: false, text: C.paused(job.name) };
    const session = await this.acquire(target, PRIORITY.COMMAND);
    let before;
    try {
      // The state read after the click (never one read before it).
      let answer;
      try {
        answer = await session.request({
          method: 'GET',
          path: PATHS.STATE,
          accept: MEDIA.STATE,
          timeout: Math.max(200, job.clickAt + TIMINGS.commandSendBy - this.monotonic()),
        });
      } catch (err) {
        return {
          ok: false,
          text: err.code === 'ABORTED' ? C.cancelled(job.name) : C.unreachable(job.name),
        };
      }
      const state = answer.status === 200 ? parseState(answer.json) : undefined;
      if (!state?.serial) return { ok: false, text: C.unreachable(job.name) };
      if (state.serial !== job.serial) return { ok: false, text: C.otherDevice(job.name) };
      before = state.valve;
      if (before === 'open' || before === 'opening') return { ok: true, text: C.already(job.name) };
      if (before !== 'closed') return { ok: false, text: C.valveUnknown(job.name) };
      // The last checks, synchronous with the request: nothing can change between them.
      if (!this.config.allowWaterOpen) return { ok: false, text: C.notAllowed(job.name) };
      if ((this.stopSeq.get(job.serial) ?? 0) !== job.seq || this.stops.has(job.serial)) {
        return { ok: false, text: C.cancelled(job.name) };
      }
      if (tooLate() || this.closed) return { ok: false, text: C.late(job.name) };
      job.sent = true;
      let written;
      try {
        const { status } = await session.request(
          {
            method: 'PUT',
            path: PATHS.VALVE,
            contentType: MEDIA.VALVE_CHANGE,
            body: { state: 'open' },
            timeout: TIMINGS.writeTimeout,
          },
          { abortable: false },
        );
        written = status >= 200 && status < 300 ? 'ok' : status < 500 ? 'refused' : 'unknown';
      } catch (err) {
        written = err.sent ? 'unknown' : 'error';
      }
      if (written === 'error' || written === 'refused') {
        return { ok: false, text: C.notSent(job.name) };
      }
      this.logger.info(`${job.name}: turn-on sent`);
    } finally {
      session.release();
    }
    this.commandSeq += 1;
    const seq = this.commandSeq;
    const sentAt = this.monotonic();
    const seen = await this.followOpen(job, job.clickAt + TIMINGS.commandAnswerBy);
    if (seen === 'open') return { ok: true, text: C.confirmed(job.name), seq };
    // Followed in the background: the status says what the Sonic shows.
    this.followLater(job, seq, sentAt);
    if (seen === 'opening') return { ok: true, text: C.opening(job.name), seq };
    return { ok: true, text: C.unconfirmed(job.name), seq };
  }

  /** Reads after a turn-on until `deadline`: 'open', 'opening', or the last state seen. */
  async followOpen(job, deadline) {
    let last;
    while (this.monotonic() < deadline && !this.closed) {
      await this.pause(Math.min(TIMINGS.confirmEvery, deadline - this.monotonic()));
      const left = deadline - this.monotonic();
      if (left < 200 || (this.stopSeq.get(job.serial) ?? 0) !== job.seq) break;
      const target = this.bySerial.get(job.serial);
      if (!target) break;
      const state = await this.readState(target, {
        priority: PRIORITY.COMMAND,
        timeout: Math.min(TIMINGS.readTimeout, left),
      });
      if (state?.serial !== job.serial) continue;
      last = state.valve;
      if (last === 'open') return last;
    }
    return last;
  }

  followLater(job, seq, sentAt) {
    for (const delay of TIMINGS.followUps) {
      this.after(Math.max(0, sentAt + delay - this.monotonic()), () => {
        if (this.closed || this.lastCommand?.seq !== seq) return;
        const target = this.bySerial.get(job.serial);
        if (!target) return;
        this.readState(target, { priority: PRIORITY.COMMAND })
          .then((state) => {
            if (this.closed || this.lastCommand?.seq !== seq || state?.serial !== job.serial)
              return;
            if (state.valve === 'open') {
              this.setLast(C.confirmed(job.name), seq);
            } else if (delay === TIMINGS.followUps.at(-1)) {
              this.setLast(C.noEffect(job.name), seq);
            }
            this.statusNow().catch(() => {});
          })
          .catch(() => {});
      });
    }
  }

  setLast(text, seq) {
    this.lastCommand = { text, seq };
  }

  // --- Status ------------------------------------------------------------------

  statusOf() {
    let connected = false;
    let message;
    if (!this.started) {
      message = T.noConfig;
    } else if (this.config.problem) {
      message = T.problem(this.config.problem);
    } else {
      const lines = this.polled.map((target) => {
        if (target.duplicate) return T.duplicate(target.label, target.duplicate);
        if (target.error) return T.targetError(target.label, target.error);
        if (target.serial && target.lastOk > -Infinity) {
          connected = true;
          return T.targetOk(target.label, target.serial, target.valve);
        }
        return T.targetWaiting(target.label);
      });
      message = lines.reduce((a, b) => join(a, b), T.header(this.polled.length));
      if (this.memoryState !== 'ok') message = join(message, T.storeUnreadable);
    }
    if (this.polled.some((t) => t.meterDown)) message = join(message, T.meterDown);
    if (this.givenUp.length > 0) {
      message = join(message, T.stopsGivenUp(this.givenUp.join(', ')));
    }
    if (this.stops.size > 0) {
      const held = [...this.stops.values()].filter((stop) => stop.held).length;
      message = join(message, T.stopsKept(this.stops.size, held));
    }
    if (this.lastCommand) message = join(message, T.lastCommand(this.lastCommand.text));
    return { connected, message };
  }

  async statusNow() {
    if (this.closed) return;
    const { connected, message } = this.statusOf();
    await this.sendStatus(connected, message);
  }

  async sendStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.statusKey) return;
    this.statusKey = key;
    this.statusAt = this.monotonic();
    try {
      await this.gladys.setConnectionStatus(connected, message);
    } catch (err) {
      this.statusKey = undefined;
      this.logger.warn(`setConnectionStatus failed: ${err.message}`);
    }
  }

  /** Something changed: the status within 5 s, never more often. */
  statusSoon() {
    if (this.timersById.status) return;
    const wait = Math.max(0, this.statusAt + TIMINGS.statusEvery - this.monotonic());
    this.later('status', wait, () => this.statusNow());
  }

  // --- The configuration screen button -----------------------------------------

  /**
   * Lifts the pauses and reads each Sonic again, never sooner than the read
   * interval after its last request (the next read is moved earlier only).
   */
  async testConnection() {
    const mono = this.monotonic();
    if (mono - this.lastTestAt < TIMINGS.testEvery) {
      return word(TEST.tooSoon, this.config.language);
    }
    this.lastTestAt = mono;
    if (!this.started) return word(TEST.noConfig, this.config.language);
    if (this.config.problem) {
      return word(TEST.problem(this.config.problem), this.config.language);
    }
    if (this.memoryState === 'invalid') {
      // The user asks for it: a file that is not ours is replaced.
      this.memoryState = 'ok';
      this.memory = { stops: [], meters: {} };
      await this.saveMemory();
    }
    let soonest = Infinity;
    for (const target of this.polled) {
      target.pauseUntil = -Infinity;
      target.pauseFor = 0;
      const wait = Math.max(0, target.lastTry + this.config.interval - mono);
      soonest = Math.min(soonest, wait);
      this.later(`read:${target.label}`, wait, () => this.poll(target));
    }
    return word(TEST.started(Math.ceil(soonest / 1000)), this.config.language);
  }

  // --- Shutdown ----------------------------------------------------------------

  async shutdown() {
    // The shutoffs kept and the meter floors are on /data before leaving (bounded wait).
    if (!this.closed) await this.saveMemory();
    this.closed = true;
    this.generation += 1;
    this.clearTimers();
    for (const id of this.stopTimers.values()) this.timers.clearTimeout(id);
    this.stopTimers.clear();
    for (const id of this.loose) this.timers.clearTimeout(id);
    this.loose.clear();
    for (const wake of [...this.waking]) wake();
    this.waking.clear();
    this.timers.clearTimeout(this.storeTimer);
    this.timers.clearTimeout(this.configTimer);
    this.publisher.stop();
    for (const target of this.targets.values()) {
      // Everything cut, a valve change too: a shutoff kept is in /data (saved
      // above) and leaves again at the next start.
      target.session?.current?.controller.abort();
    }
    await Promise.allSettled([...this.inflight]);
  }
}
