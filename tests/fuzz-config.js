#!/usr/bin/env -S gjs -m
/**
 * @file tests/fuzz-config.js
 * @brief Defensive standalone GJS property & boundary test harness for CI/QA.
 *        Validates sanitization, argv invariants, prototype-safety, icon resolution,
 *        and GVariant decoding without requiring a running GNOME Shell session.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
  DEFAULT_NOISE_TYPE,
  DEFAULT_ICON_STYLE,
  DEFAULT_VOLUME,
  FALLBACK_ICON_NAME,
  NOISE_PROFILES,
  ICON_OPTIONS,
  ICON_MAP,
  VALID_NOISE_TYPES,
  VALID_ICON_STYLES,
  NOISE_SHORT_NAMES,
  sanitizeNoiseType,
  sanitizeIconStyle,
  sanitizeVolume,
  resolveIconFilename,
  resolveIconGIcon,
  buildGstArgv,
  parsePrepareForSleepVariant,
} from '../core/config.js';

/**
 * Asserts that a test invariant holds, throwing an Error on failure.
 * @param {boolean} condition - Expression expected to evaluate truthy.
 * @param {string} message - Diagnostic message emitted when the invariant fails.
 * @returns {void}
 */
function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED] ${message}`);
  }
}

// 0. Canonical table consistency invariants
assert(
  NOISE_PROFILES.length === VALID_NOISE_TYPES.size &&
    NOISE_PROFILES.length === NOISE_SHORT_NAMES.size,
  'NOISE_PROFILES, VALID_NOISE_TYPES, and NOISE_SHORT_NAMES must stay in sync'
);
assert(
  ICON_OPTIONS.length === VALID_ICON_STYLES.size &&
    ICON_OPTIONS.length === ICON_MAP.size,
  'ICON_OPTIONS, VALID_ICON_STYLES, and ICON_MAP must stay in sync'
);
assert(
  VALID_NOISE_TYPES.has(DEFAULT_NOISE_TYPE),
  'DEFAULT_NOISE_TYPE must exist in VALID_NOISE_TYPES'
);
assert(
  VALID_ICON_STYLES.has(DEFAULT_ICON_STYLE),
  'DEFAULT_ICON_STYLE must exist in VALID_ICON_STYLES'
);

// 1. Adversarial & boundary string corpus (non-weaponized QA vectors)
const STRING_CORPUS = [
  '',
  ' ',
  '\0',
  'white-noise\0extra',
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '../metadata.json',
  '../../etc/hostname',
  '/abs/path.svg',
  'WHITE-NOISE',
  'wave=sine',
  '!',
  'a'.repeat(65536),
  '🔊\u202Ertl-override',
  null,
  undefined,
  12345,
  {},
];

for (const candidate of STRING_CORPUS) {
  const safeNoise = sanitizeNoiseType(candidate);
  assert(
    VALID_NOISE_TYPES.has(safeNoise) && safeNoise === DEFAULT_NOISE_TYPE,
    `sanitizeNoiseType leaked invalid value: ${String(safeNoise)}`
  );

  const safeStyle = sanitizeIconStyle(candidate);
  assert(
    VALID_ICON_STYLES.has(safeStyle) && safeStyle === DEFAULT_ICON_STYLE,
    `sanitizeIconStyle leaked invalid value: ${String(safeStyle)}`
  );

  const iconFilename = resolveIconFilename(candidate);
  assert(
    typeof iconFilename === 'string' &&
      iconFilename.endsWith('-symbolic.svg') &&
      !iconFilename.includes('/') &&
      !iconFilename.includes('..'),
    `resolveIconFilename returned unsafe filename: ${String(iconFilename)}`
  );

  const argv = buildGstArgv('/usr/bin/gst-launch-1.0', candidate, 0.5);
  assert(
    argv[2] === `wave=${DEFAULT_NOISE_TYPE}`,
    `buildGstArgv failed to sanitize noiseType: ${argv[2]}`
  );
}

// Verify every valid noise type and icon style round-trips cleanly
for (const profile of NOISE_PROFILES) {
  assert(
    sanitizeNoiseType(profile.type) === profile.type,
    `Valid noise type failed round-trip: ${profile.type}`
  );
}

for (const option of ICON_OPTIONS) {
  assert(
    sanitizeIconStyle(option.key) === option.key,
    `Valid icon style failed round-trip: ${option.key}`
  );
  assert(
    resolveIconFilename(option.key) === option.filename,
    `Icon filename mismatch for ${option.key}`
  );
}

// 2. IEEE-754 floating-point boundary & PRNG property corpus for volume + argv
const FLOAT_CORPUS = [
  0.0,
  -0.0,
  1.0,
  0.7,
  -0.00001,
  1.00001,
  Number.MIN_VALUE,
  Number.MAX_VALUE,
  Number.EPSILON,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -1e308,
  1e308,
  0.30000000000000004,
  null,
  undefined,
  '0.5',
  {},
];

// Deterministic PRNG fuzz loop (1,000 iterations)
let seed = 0x5f3759df;
for (let i = 0; i < 1000; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  FLOAT_CORPUS.push((seed / 0xffffffff) * 4.0 - 2.0);
}

assert(
  Object.is(sanitizeVolume(-0.0), 0),
  'sanitizeVolume(-0.0) must normalize negative zero to +0'
);
assert(
  sanitizeVolume(Number.POSITIVE_INFINITY) === DEFAULT_VOLUME,
  'sanitizeVolume(+Infinity) must fall back to DEFAULT_VOLUME'
);
assert(
  sanitizeVolume(Number.NEGATIVE_INFINITY) === DEFAULT_VOLUME,
  'sanitizeVolume(-Infinity) must fall back to DEFAULT_VOLUME'
);
assert(
  sanitizeVolume(Number.NaN) === DEFAULT_VOLUME,
  'sanitizeVolume(NaN) must fall back to DEFAULT_VOLUME'
);

for (const rawVol of FLOAT_CORPUS) {
  const vol = sanitizeVolume(rawVol);
  assert(
    typeof vol === 'number' && Number.isFinite(vol) && vol >= 0.0 && vol <= 1.0,
    `sanitizeVolume failed bounds invariant for ${String(rawVol)} -> ${String(vol)}`
  );

  const argv = buildGstArgv('/usr/bin/gst-launch-1.0', 'pink-noise', vol);
  assert(Array.isArray(argv) && argv.length === 8, 'Unexpected argv length');
  assert(argv[0] === '/usr/bin/gst-launch-1.0', 'Binary path must be pinned');
  assert(/^wave=[a-z-]+$/.test(argv[2]), `Unsafe wave arg: ${argv[2]}`);
  assert(
    /^volume=(0\.\d{4}|1\.0000)$/.test(argv[5]),
    `Unsafe volume arg: ${argv[5]}`
  );
}

// Verify buildGstArgv rejects invalid binary paths
for (const badPath of ['', null, undefined, 42, {}]) {
  let threw = false;
  try {
    buildGstArgv(badPath, 'white-noise', 0.5);
  } catch (e) {
    threw = e instanceof TypeError;
  }
  assert(
    threw,
    `buildGstArgv must throw TypeError for invalid path: ${String(badPath)}`
  );
}

// 3. Icon GIcon resolution invariants (no synchronous I/O)
const fallbackIcon = resolveIconGIcon(null, 'medium-sharp');
assert(
  fallbackIcon instanceof Gio.ThemedIcon &&
    fallbackIcon.get_names().includes(FALLBACK_ICON_NAME),
  'resolveIconGIcon(null, ...) must return themed fallback icon'
);

const rootDir = Gio.File.new_for_path(GLib.get_current_dir());
const resolvedFileIcon = resolveIconGIcon(rootDir, '__proto__');
assert(
  resolvedFileIcon instanceof Gio.FileIcon &&
    resolvedFileIcon.get_file().get_basename().endsWith('-symbolic.svg'),
  'resolveIconGIcon with prototype key must resolve to safe default SVG FileIcon'
);

// 4. Malformed D-Bus GVariant corpus for PrepareForSleep
const VARIANT_CORPUS = [
  { variant: null, expected: null },
  { variant: undefined, expected: null },
  { variant: {}, expected: null },
  { variant: new GLib.Variant('()', []), expected: null },
  { variant: new GLib.Variant('(s)', ['true']), expected: null },
  { variant: new GLib.Variant('(u)', [1]), expected: null },
  { variant: new GLib.Variant('(bb)', [true, false]), expected: null },
  { variant: new GLib.Variant('(b)', [true]), expected: true },
  { variant: new GLib.Variant('(b)', [false]), expected: false },
];

for (const { variant, expected } of VARIANT_CORPUS) {
  const parsed = parsePrepareForSleepVariant(variant);
  assert(
    parsed === expected,
    `Variant mismatch for ${variant?.get_type_string?.() ?? String(variant)}: got ${String(parsed)}`
  );
}

console.log('[PASS] All defensive property and boundary invariants held.');
