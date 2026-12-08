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
} from '../src/core/config.js';
import { AudioStreamManager } from '../src/audio/streamManager.js';
import {
  DEFAULT_SETTINGS,
  ENABLE_LOGGING_KEY,
  ICON_STYLE_OPTIONS,
  NOISE_TYPE_OPTIONS,
  SETTING_KEYS,
  SETTING_RANGES,
  createSettingsData,
} from '../src/settings/data.js';
import { PowerMonitor } from '../src/system/powerMonitor.js';
import { logger } from '../src/utils/logger.js';

// Subprocess probe entrypoint used below to verify read-only GJS console output
if (GLib.getenv('GNOME_GENERATIVE_NOISE_LOGGER_PROBE') === '1') {
  logger.log(false, 'SUPPRESSED_LOG');
  logger.debug(false, 'SUPPRESSED_DEBUG');
  logger.info(false, 'SUPPRESSED_INFO');
  logger.warn(false, 'SUPPRESSED_WARN');
  logger.error(false, 'SUPPRESSED_ERROR', new Error('SUPPRESSED_EXC'));

  logger.log(true, 'ctl\r\n\x00\x1b[31m\x7f\u009bend');
  logger.debug(true, 'probe-debug');
  logger.info(true, 'x'.repeat(500));
  logger.warn(true, 'probe-warn');
  logger.error(true, 'failure\nmsg', new Error('inner\r\nerr'));
  logger.error(true, 'plain error', null);
} else {
  runAllTests();
}

/**
 * Asserts that a test invariant holds, throwing an Error on failure.
 *
 * @param {boolean} condition - Expression expected to evaluate truthy.
 * @param {string} message - Diagnostic message emitted when the invariant fails.
 * @returns {void}
 */
function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED] ${message}`);
  }
}

/**
 * Formats an arbitrary test value into a readable diagnostic string without
 * falling back to `Object.prototype.toString()` (`[object Object]`).
 *
 * @param {unknown} value - Test corpus value to format.
 * @returns {string} Human-readable representation for assertion messages.
 */
function formatTestValue(value) {
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  try {
    return JSON.stringify(value) ?? typeof value;
  } catch {
    return typeof value;
  }
}

/**
 * Builds the adversarial and boundary string corpus for QA fuzzing.
 *
 * @returns {Array<unknown>} Corpus of invalid strings and non-string values.
 */
function createStringCorpus() {
  return [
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
}

/**
 * Resolves the `gjs` executable from a pinned list of trusted system paths.
 *
 * @returns {string} Absolute path to the `gjs` binary.
 */
function resolveTrustedGjsBinary() {
  const trustedGjsPaths = [
    '/usr/bin/gjs',
    '/bin/gjs',
    '/run/current-system/sw/bin/gjs',
    '/usr/local/bin/gjs',
  ];
  const gjsBinary = trustedGjsPaths.find((candidate) =>
    GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE)
  );
  assert(
    typeof gjsBinary === 'string',
    'Expected gjs binary in a trusted system path for logger probe'
  );
  return gjsBinary;
}

/**
 * Validates canonical catalog consistency invariants.
 *
 * @returns {void}
 */
function testCatalogConsistency() {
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
}

/**
 * Validates string sanitization and valid-option round-trips.
 *
 * @param {ReadonlyArray<unknown>} stringCorpus - Adversarial input values.
 * @returns {void}
 */
function testStringSanitization(stringCorpus) {
  for (const candidate of stringCorpus) {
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
}

/**
 * Validates IEEE-754 floating-point boundary handling and `buildGstArgv` invariants.
 *
 * @returns {void}
 */
function testVolumeAndArgvBoundaries() {
  const floatCorpus = [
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
    floatCorpus.push((seed / 0xffffffff) * 4.0 - 2.0);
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

  for (const rawVol of floatCorpus) {
    const vol = sanitizeVolume(rawVol);
    assert(
      typeof vol === 'number' &&
        Number.isFinite(vol) &&
        vol >= 0.0 &&
        vol <= 1.0,
      `sanitizeVolume failed bounds invariant for ${formatTestValue(rawVol)} -> ${String(vol)}`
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

  for (const badPath of ['', null, undefined, 42, {}]) {
    let threw = false;
    try {
      buildGstArgv(badPath, 'white-noise', 0.5);
    } catch (e) {
      threw = e instanceof TypeError;
    }
    assert(
      threw,
      `buildGstArgv must throw TypeError for invalid path: ${formatTestValue(badPath)}`
    );
  }
}

/**
 * Validates non-blocking `Gio.Icon` resolution invariants.
 *
 * @returns {void}
 */
function testIconResolution() {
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
}

/**
 * Validates malformed and valid D-Bus `PrepareForSleep` `GVariant` decoding.
 *
 * @returns {void}
 */
function testPrepareForSleepVariants() {
  const variantCorpus = [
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

  for (const { variant, expected } of variantCorpus) {
    const parsed = parsePrepareForSleepVariant(variant);
    assert(
      parsed === expected,
      `Variant mismatch for ${variant?.get_type_string?.() ?? formatTestValue(variant)}: got ${String(parsed)}`
    );
  }
}

/**
 * Validates settings data metadata and accessor sanitization invariants.
 *
 * @param {ReadonlyArray<unknown>} stringCorpus - Adversarial input values.
 * @returns {void}
 */
function testSettingsDataAccessors(stringCorpus) {
  assert(
    ENABLE_LOGGING_KEY === 'enable-logging' &&
      SETTING_KEYS.ENABLE_LOGGING === ENABLE_LOGGING_KEY,
    'ENABLE_LOGGING_KEY must match SETTING_KEYS.ENABLE_LOGGING'
  );
  assert(
    NOISE_TYPE_OPTIONS.length === NOISE_PROFILES.length &&
      ICON_STYLE_OPTIONS.length === ICON_OPTIONS.length,
    'Settings option lists must mirror src/core/config.js catalogs'
  );
  assert(
    DEFAULT_SETTINGS.NOISE_TYPE === DEFAULT_NOISE_TYPE &&
      DEFAULT_SETTINGS.ICON_STYLE === DEFAULT_ICON_STYLE &&
      DEFAULT_SETTINGS.VOLUME === DEFAULT_VOLUME &&
      DEFAULT_SETTINGS.ENABLE_LOGGING === false,
    'DEFAULT_SETTINGS must match schema defaults'
  );
  assert(
    SETTING_RANGES.VOLUME.min === 0.0 && SETTING_RANGES.VOLUME.max === 1.0,
    'SETTING_RANGES.VOLUME must match [0.0, 1.0]'
  );

  for (const missingSettings of [null, undefined, {}]) {
    const fallbackData = createSettingsData(missingSettings);
    assert(
      fallbackData.NOISE_TYPE.get() === DEFAULT_NOISE_TYPE &&
        fallbackData.ICON_STYLE.get() === DEFAULT_ICON_STYLE &&
        fallbackData.VOLUME.get() === DEFAULT_VOLUME &&
        fallbackData.ENABLE_LOGGING.get() === false,
      'createSettingsData must return defaults when settings backend is missing'
    );
    fallbackData.NOISE_TYPE.set('pink-noise');
    fallbackData.ICON_STYLE.set('default');
    fallbackData.VOLUME.set(0.5);
    fallbackData.ENABLE_LOGGING.set(true);
  }

  const backingStore = new Map([
    [SETTING_KEYS.NOISE_TYPE, DEFAULT_NOISE_TYPE],
    [SETTING_KEYS.ICON_STYLE, DEFAULT_ICON_STYLE],
    [SETTING_KEYS.VOLUME, DEFAULT_VOLUME],
    [SETTING_KEYS.ENABLE_LOGGING, false],
  ]);
  const mockSettings = {
    get_string: (key) => backingStore.get(key),
    set_string: (key, val) => backingStore.set(key, val),
    get_double: (key) => backingStore.get(key),
    set_double: (key, val) => backingStore.set(key, val),
    get_boolean: (key) => backingStore.get(key),
    set_boolean: (key, val) => backingStore.set(key, val),
  };
  const settingsData = createSettingsData(mockSettings);

  for (const candidate of stringCorpus) {
    settingsData.NOISE_TYPE.set(candidate);
    assert(
      settingsData.NOISE_TYPE.get() === DEFAULT_NOISE_TYPE,
      `NOISE_TYPE.set leaked invalid value: ${String(settingsData.NOISE_TYPE.get())}`
    );
    settingsData.ICON_STYLE.set(candidate);
    assert(
      settingsData.ICON_STYLE.get() === DEFAULT_ICON_STYLE,
      `ICON_STYLE.set leaked invalid value: ${String(settingsData.ICON_STYLE.get())}`
    );
  }

  settingsData.NOISE_TYPE.set('pink-noise');
  assert(
    settingsData.NOISE_TYPE.get() === 'pink-noise',
    'NOISE_TYPE should accept valid profile key'
  );
  settingsData.ICON_STYLE.set('compact-wave');
  assert(
    settingsData.ICON_STYLE.get() === 'compact-wave',
    'ICON_STYLE should accept valid icon key'
  );

  for (const badVol of [
    null,
    undefined,
    '',
    '   ',
    true,
    false,
    Symbol('vol'),
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    {},
  ]) {
    settingsData.VOLUME.set(badVol);
    assert(
      settingsData.VOLUME.get() === DEFAULT_VOLUME,
      `VOLUME.set must fall back to default for ${formatTestValue(badVol)}`
    );
  }

  settingsData.VOLUME.set(-0.0);
  assert(
    Object.is(settingsData.VOLUME.get(), 0),
    'VOLUME.set(-0.0) must normalize negative zero to +0'
  );
  settingsData.VOLUME.set(-5);
  assert(settingsData.VOLUME.get() === 0, 'VOLUME.set must clamp below min');
  settingsData.VOLUME.set(5);
  assert(settingsData.VOLUME.get() === 1, 'VOLUME.set must clamp above max');
  settingsData.VOLUME.set('0.42');
  assert(
    Math.abs(settingsData.VOLUME.get() - 0.42) < Number.EPSILON,
    'VOLUME.set should accept finite numeric strings'
  );

  settingsData.ENABLE_LOGGING.set(1);
  assert(
    settingsData.ENABLE_LOGGING.get() === true,
    'ENABLE_LOGGING.set must coerce truthy values to boolean true'
  );
  settingsData.ENABLE_LOGGING.set(0);
  assert(
    settingsData.ENABLE_LOGGING.get() === false,
    'ENABLE_LOGGING.set must coerce falsy values to boolean false'
  );
}

/**
 * Validates conditional journal logger output and control-character sanitization.
 *
 * @param {string} gjsBinary - Trusted absolute path to `gjs`.
 * @returns {void}
 */
function testLoggerInvariants(gjsBinary) {
  const scriptPath = Gio.File.new_for_uri(import.meta.url).get_path();
  const launcher = Gio.SubprocessLauncher.new(
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE
  );
  launcher.setenv('GNOME_GENERATIVE_NOISE_LOGGER_PROBE', '1', true);
  launcher.setenv('G_MESSAGES_DEBUG', 'Gjs-Console', true);
  launcher.unsetenv('G_DEBUG');

  const probeProc = launcher.spawnv([gjsBinary, '-m', scriptPath]);
  const [, combinedOutput] = probeProc.communicate_utf8(null, null);
  assert(
    probeProc.get_successful(),
    `Logger probe exited unsuccessfully: ${String(combinedOutput)}`
  );

  const output = combinedOutput ?? '';
  for (const token of [
    'SUPPRESSED_LOG',
    'SUPPRESSED_DEBUG',
    'SUPPRESSED_INFO',
    'SUPPRESSED_WARN',
    'SUPPRESSED_ERROR',
    'SUPPRESSED_EXC',
  ]) {
    assert(
      !output.includes(token),
      `logger emitted output while disabled (${token})`
    );
  }

  assert(
    output.includes('[GnomeGenerativeNoise] ctl    [31m  end'),
    `logger.log must prefix and replace ASCII/C1 control characters: ${output}`
  );
  assert(
    output.includes('[GnomeGenerativeNoise] probe-debug'),
    'logger.debug must emit prefixed output when enabled'
  );
  assert(
    output.includes(`[GnomeGenerativeNoise] ${'x'.repeat(256)}`) &&
      !output.includes('x'.repeat(257)),
    'logger must cap sanitized message payloads at 256 characters'
  );
  assert(
    output.includes('[GnomeGenerativeNoise] probe-warn'),
    'logger.warn must emit prefixed output when enabled'
  );
  assert(
    output.includes('[GnomeGenerativeNoise] failure msg:\nError: inner  err'),
    `logger.error must sanitize both message and exception: ${output}`
  );
  assert(
    output.includes('[GnomeGenerativeNoise] plain error\n') &&
      !output.includes('[GnomeGenerativeNoise] plain error:'),
    'logger.error without exception must omit trailing colon/newline'
  );

  for (const line of output.split('\n')) {
    if (line.includes('[GnomeGenerativeNoise]')) {
      assert(
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u001f\u007f-\u009f]/.test(line),
        `Emitted logger line still contained control characters: ${line}`
      );
    }
  }
}

/**
 * Validates `AudioStreamManager` lifecycle and whitelist rejection invariants.
 *
 * @param {string} gjsBinary - Trusted absolute executable path used for mock lookup.
 * @returns {void}
 */
function testAudioStreamManager(gjsBinary) {
  const missingErrors = [];
  const missingStates = [];
  const missingBinaryManager = new AudioStreamManager({
    isLoggingEnabled: () => false,
    trustedGstPaths: [],
    onError: (kind, err) => missingErrors.push({ kind, err }),
    onStateChanged: (playing) => missingStates.push(playing),
  });
  assert(
    missingBinaryManager.isPlaying === false,
    'AudioStreamManager must start in stopped state'
  );
  assert(
    missingBinaryManager.start('white-noise', 0.5) === false,
    'AudioStreamManager.start must return false when gst binary is missing'
  );
  assert(
    missingErrors.length === 1 &&
      missingErrors[0].kind === 'missing-binary' &&
      missingErrors[0].err === null,
    'AudioStreamManager must report missing-binary error kind'
  );
  assert(
    missingStates.length === 1 && missingStates[0] === false,
    'AudioStreamManager must notify stopped state after missing-binary failure'
  );
  missingBinaryManager.destroy();
  missingBinaryManager.destroy();
  assert(
    missingBinaryManager.start('white-noise', 0.5) === false &&
      missingErrors.length === 1,
    'AudioStreamManager.start must be a silent no-op after destroy()'
  );

  const invalidErrors = [];
  const invalidNoiseManager = new AudioStreamManager({
    isLoggingEnabled: () => false,
    trustedGstPaths: [gjsBinary],
    onError: (kind, err) => invalidErrors.push({ kind, err }),
  });
  assert(
    invalidNoiseManager.start('__proto__', 0.5) === false &&
      invalidNoiseManager.isPlaying === false,
    'AudioStreamManager must reject non-whitelisted noise types before spawn'
  );
  assert(
    invalidErrors.length === 1 &&
      invalidErrors[0].kind === 'spawn-failed' &&
      invalidErrors[0].err instanceof Error,
    'AudioStreamManager must report spawn-failed error for invalid noise type'
  );
  invalidNoiseManager.destroy();
}

/**
 * Validates idempotent teardown behavior of `PowerMonitor`.
 *
 * @returns {void}
 */
function testPowerMonitorTeardown() {
  const powerMonitor = new PowerMonitor({
    isLoggingEnabled: () => false,
    onSleep: () => {},
    onWake: () => {},
  });
  powerMonitor.destroy();
  powerMonitor.destroy();
  powerMonitor.start();
}

/**
 * Executes all property, boundary, settings-data, and logger invariants.
 *
 * @returns {void}
 */
function runAllTests() {
  const stringCorpus = createStringCorpus();
  const gjsBinary = resolveTrustedGjsBinary();

  testCatalogConsistency();
  testStringSanitization(stringCorpus);
  testVolumeAndArgvBoundaries();
  testIconResolution();
  testPrepareForSleepVariants();
  testSettingsDataAccessors(stringCorpus);
  testLoggerInvariants(gjsBinary);
  testAudioStreamManager(gjsBinary);
  testPowerMonitorTeardown();

  console.log('[PASS] All defensive property and boundary invariants held.');
}
