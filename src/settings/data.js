/*
 * GNOME Generative Noise for GNOME Shell
 *
 * Copyright (C) 2026
 *     Kyle Baker <https://github.com/kyleabaker/gnome-generative-noise>
 *
 * This file is part of the gnome-shell extension gnome-generative-noise.
 *
 * gnome-shell extension gnome-generative-noise is free software: you can
 * redistribute it and/or modify it under the terms of the GNU
 * General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option)
 * any later version.
 *
 * gnome-shell extension gnome-generative-noise is distributed in the hope that it
 * will be useful, but WITHOUT ANY WARRANTY; without even the
 * implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
 * PURPOSE.  See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with gnome-shell extension gnome-generative-noise.  If not, see
 * <http://www.gnu.org/licenses/>.
 */

import {
  DEFAULT_ICON_STYLE,
  DEFAULT_NOISE_TYPE,
  DEFAULT_VOLUME,
  ICON_OPTIONS,
  MAX_VOLUME,
  MIN_VOLUME,
  NOISE_PROFILES,
} from '../core/config.js';

/**
 * Canonical GSettings key names for the extension schema.
 * @type {Readonly<{NOISE_TYPE: string, ICON_STYLE: string, VOLUME: string, ENABLE_LOGGING: string}>}
 */
export const SETTING_KEYS = Object.freeze({
  NOISE_TYPE: 'noise-type',
  ICON_STYLE: 'icon-style',
  VOLUME: 'volume',
  ENABLE_LOGGING: 'enable-logging',
});

/**
 * GSettings key controlling verbose journal logging.
 * @type {string}
 */
export const ENABLE_LOGGING_KEY = SETTING_KEYS.ENABLE_LOGGING;

/**
 * Allowed string identifiers for the `noise-type` preference.
 * @type {ReadonlyArray<string>}
 */
export const NOISE_TYPE_OPTIONS = Object.freeze(
  NOISE_PROFILES.map((profile) => profile.type)
);

/**
 * Allowed string identifiers for the `icon-style` preference.
 * @type {ReadonlyArray<string>}
 */
export const ICON_STYLE_OPTIONS = Object.freeze(
  ICON_OPTIONS.map((option) => option.key)
);

/**
 * Default values for all GSettings keys defined by this extension.
 * @type {Readonly<{NOISE_TYPE: string, ICON_STYLE: string, VOLUME: number, ENABLE_LOGGING: boolean}>}
 */
export const DEFAULT_SETTINGS = Object.freeze({
  NOISE_TYPE: DEFAULT_NOISE_TYPE,
  ICON_STYLE: DEFAULT_ICON_STYLE,
  VOLUME: DEFAULT_VOLUME,
  ENABLE_LOGGING: false,
});

/**
 * Inclusive numeric bounds enforced on floating-point GSettings keys.
 * @type {Readonly<{VOLUME: Readonly<{min: number, max: number}>}>}
 */
export const SETTING_RANGES = Object.freeze({
  VOLUME: Object.freeze({ min: MIN_VOLUME, max: MAX_VOLUME }),
});

/**
 * Coerces and clamps an untrusted double setting value to an optional inclusive range.
 *
 * @param {any} value - Raw caller-supplied setting value.
 * @param {number} fallback - Default value returned when coercion yields a non-finite number.
 * @param {Readonly<{min: number, max: number}> | undefined} range - Optional inclusive numeric bounds.
 * @returns {number} Normalized finite number with `-0` coerced to `+0`.
 * @private
 */
function sanitizeDoubleSetting(value, fallback, range) {
  const isBlank =
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'symbol' ||
    (typeof value === 'string' && value.trim() === '');
  const num = isBlank ? Number.NaN : Number(value);
  if (!Number.isFinite(num)) {
    return fallback === 0 ? 0 : fallback;
  }
  const clamped = range ? Math.max(range.min, Math.min(range.max, num)) : num;
  return clamped === 0 ? 0 : clamped;
}

/**
 * Create the settings data object for the extension and preferences window.
 *
 * @param {object} settings - Gio.Settings instance.
 * @returns {Record<string, { get: () => any, set: (v: any) => void }>} Settings data accessor object.
 */
export function createSettingsData(settings) {
  const stringKeys = [
    ['NOISE_TYPE', SETTING_KEYS.NOISE_TYPE, NOISE_TYPE_OPTIONS],
    ['ICON_STYLE', SETTING_KEYS.ICON_STYLE, ICON_STYLE_OPTIONS],
  ];

  const doubleKeys = [['VOLUME', SETTING_KEYS.VOLUME]];

  const booleanKeys = [['ENABLE_LOGGING', SETTING_KEYS.ENABLE_LOGGING]];

  const data = {};

  for (const [prop, key, options] of stringKeys) {
    data[prop] = {
      get: () => settings?.get_string?.(key) ?? DEFAULT_SETTINGS[prop],
      set: (v) => {
        const safe =
          typeof v === 'string' && options.includes(v)
            ? v
            : DEFAULT_SETTINGS[prop];
        settings?.set_string?.(key, safe);
      },
    };
  }

  for (const [prop, key] of doubleKeys) {
    const range = SETTING_RANGES[prop];
    data[prop] = {
      get: () => settings?.get_double?.(key) ?? DEFAULT_SETTINGS[prop],
      set: (v) => {
        const safe = sanitizeDoubleSetting(v, DEFAULT_SETTINGS[prop], range);
        settings?.set_double?.(key, safe);
      },
    };
  }

  for (const [prop, key] of booleanKeys) {
    data[prop] = {
      get: () => settings?.get_boolean?.(key) ?? DEFAULT_SETTINGS[prop],
      set: (v) => settings?.set_boolean?.(key, Boolean(v)),
    };
  }

  return data;
}
