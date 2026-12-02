// -----------------------------------------------------------------------------
// A Sonic -> a Gladys device and its states (pure).
//
// External ids (frozen), `<serial>` the serial number the Sonic gives in
// GET /api/sonic/ (letters, digits, `-`, `_`), never its address nor a name:
//   gladys.externalIds('watergate', '<serial>')        one Sonic
//   ...:<feature key>                                   its features (FEATURES)
// Every feature is always built, so a republished device never loses one.
//
// The valve is never a switch nor a commandable binary: a "turn everything
// off/on" (voice assistants, HomeKit, scenes on switches) must never move it.
// Closing and opening are `button/push` features; opening is refused unless
// the configuration allows it (src/app.js). The valve state is a read-only
// binary (1 open, 0 closed; opening, closing and unknown leave it unknown).
//
// Units: those the core lists (DEVICE_FEATURE_UNITS_BY_CATEGORY). The flow
// (ml/min) becomes m³/h, volumes in ml become litres (exact factors,
// src/sonic.js); millibar, °C, litres and minutes are kept.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { EXTERNAL_ID_TYPE, FEATURES as F } from './constants.js';
import { SERIAL } from './sonic.js';
import { FEATURE_NAMES, word } from './i18n.js';

const sensor = (definition) => ({
  read_only: true,
  has_feedback: false,
  keep_history: true,
  ...definition,
});
const binary = (category) => sensor({ category, type: T.SENSOR.BINARY, min: 0, max: 1 });
const button = {
  category: C.BUTTON,
  type: T.BUTTON.PUSH,
  min: 0,
  max: 1,
  read_only: false,
  has_feedback: false,
  keep_history: false,
};
const volume = (max) =>
  sensor({ category: C.VOLUME_SENSOR, type: T.VOLUME_SENSOR.DECIMAL, unit: U.LITER, min: 0, max });

/** Every feature: its Gladys definition, and the key of the values it is read from. */
export const DEFINITIONS = {
  [F.VALVE]: { ...binary(C.UNKNOWN), key: 'valve' },
  [F.WATER_CLOSE]: { ...button, command: 'close' },
  [F.WATER_OPEN]: { ...button, command: 'open' },
  [F.WATER_FLOWING]: { ...binary(C.UNKNOWN), key: 'flowing' },
  [F.FLOW]: {
    ...sensor({
      category: C.WATER_VALVE,
      type: T.WATER_VALVE.FLOW,
      unit: U.CUBIC_METER_PER_HOUR,
      min: 0,
      max: 60,
    }),
    key: 'flow',
  },
  [F.PRESSURE]: {
    ...sensor({
      category: C.PRESSURE_SENSOR,
      type: T.SENSOR.DECIMAL,
      unit: U.MILLIBAR,
      min: 0,
      max: 25_000,
    }),
    key: 'pressure',
  },
  [F.TEMPERATURE]: {
    ...sensor({
      category: C.TEMPERATURE_SENSOR,
      type: T.SENSOR.DECIMAL,
      unit: U.CELSIUS,
      min: -20,
      max: 100,
    }),
    key: 'temperature',
  },
  [F.VOLUME]: { ...volume(2_000_000_000), key: 'meter' },
  [F.EVENT_VOLUME]: { ...volume(2_000_000), key: 'eventVolume' },
  [F.ON_BATTERY]: { ...binary(C.UNKNOWN), key: 'onBattery' },
  [F.AUTO_SHUT_OFF]: { ...binary(C.UNKNOWN), key: 'asoEnabled' },
  [F.AUTO_SHUT_OFF_VOLUME]: { ...volume(3000), key: 'asoVolume' },
  [F.AUTO_SHUT_OFF_DURATION]: {
    ...sensor({
      category: C.DURATION,
      type: T.DURATION.INTEGER,
      unit: U.MINUTES,
      min: 15,
      max: 180,
    }),
    key: 'asoDuration',
  },
  [F.AUTO_SHUT_OFF_TRIGGERED]: { ...binary(C.LEAK_SENSOR), key: 'triggered' },
};

/** The features of a Sonic, in display order. */
export const FEATURE_ORDER = [
  F.VALVE,
  F.WATER_CLOSE,
  F.WATER_OPEN,
  F.WATER_FLOWING,
  F.FLOW,
  F.PRESSURE,
  F.TEMPERATURE,
  F.VOLUME,
  F.EVENT_VOLUME,
  F.ON_BATTERY,
  F.AUTO_SHUT_OFF,
  F.AUTO_SHUT_OFF_VOLUME,
  F.AUTO_SHUT_OFF_DURATION,
  F.AUTO_SHUT_OFF_TRIGGERED,
];

/** The command of a feature key ('close' | 'open'), else undefined. */
export const commandOf = (key) => DEFINITIONS[key]?.command;

export const deviceIds = (gladys, serial) => gladys.externalIds(EXTERNAL_ID_TYPE, serial);

const ID = /^ext:[^:]{1,100}:watergate:([A-Za-z0-9_-]{1,64})(?::([a-z0-9-]{1,30}))?$/;

/** `{ serial, key }` of one of our device or feature external ids, else undefined. */
export function parseExternalId(externalId) {
  if (typeof externalId !== 'string' || externalId.length > 220) {
    return undefined;
  }
  const match = ID.exec(externalId);
  if (!match || !SERIAL.test(match[1])) {
    return undefined;
  }
  const key = match[2];
  if (key !== undefined && !Object.hasOwn(DEFINITIONS, key)) {
    return undefined;
  }
  return { serial: match[1], key };
}

/** The name of a Sonic: "Watergate Sonic" and the end of its serial. */
export const deviceName = (serial) => `Watergate Sonic ${serial.slice(-6)}`;

/** The Gladys device of one Sonic (`d`: serial, firmware, address). */
export function buildDevice(gladys, d, language) {
  const ids = deviceIds(gladys, d.serial);
  return {
    name: deviceName(d.serial),
    external_id: ids.device,
    features: FEATURE_ORDER.map((key) => {
      const { key: _source, command: _command, ...def } = DEFINITIONS[key];
      return {
        name: word(FEATURE_NAMES[key], language),
        external_id: ids.feature(key),
        ...def,
      };
    }),
    params: [
      { name: 'serial', value: d.serial },
      ...(d.address ? [{ name: 'address', value: d.address }] : []),
      ...(d.firmware ? [{ name: 'firmware', value: d.firmware }] : []),
    ],
  };
}

/**
 * The states of the keys `changed` of a Sonic (`values`: Map key -> number):
 * `[{ device_feature_external_id, state }]`; an unknown value is left out
 * (never 0).
 */
export function statesOf(gladys, serial, values, changed) {
  const ids = deviceIds(gladys, serial);
  const states = [];
  for (const key of FEATURE_ORDER) {
    const def = DEFINITIONS[key];
    if (!def.key || !changed.has(def.key)) continue;
    const value = values.get(def.key);
    if (Number.isFinite(value)) {
      states.push({ device_feature_external_id: ids.feature(key), state: value });
    }
  }
  return states;
}
