/**
 * @file src/core/config.js
 * @brief Shared pure configuration tables, constants, and sanitization helpers.
 * @description Shell- and GTK-independent ESM module shared across extension.js,
 *              prefs.js, and standalone GJS test suites. Contains canonical noise
 *              profile and icon style catalogs, input validation, GStreamer argv
 *              construction, and D-Bus GVariant decoding.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

/**
 * Default procedural noise profile identifier.
 * @type {string}
 */
export const DEFAULT_NOISE_TYPE = 'white-noise';

/**
 * Default abbreviated display name used as fallback for unknown profile keys.
 * @type {string}
 */
export const DEFAULT_NOISE_SHORT_NAME = 'White Noise';

/**
 * Default status and Quick Settings icon style identifier.
 * @type {string}
 */
export const DEFAULT_ICON_STYLE = 'medium-sharp';

/**
 * Default audio output volume multiplier.
 * @type {number}
 */
export const DEFAULT_VOLUME = 0.7;

/**
 * Minimum permitted audio output volume multiplier.
 * @type {number}
 */
export const MIN_VOLUME = 0.0;

/**
 * Maximum permitted audio output volume multiplier.
 * @type {number}
 */
export const MAX_VOLUME = 1.0;

/**
 * Debounce interval (milliseconds) before restarting the audio stream on volume changes.
 * @type {number}
 */
export const VOLUME_RESTART_DEBOUNCE_MS = 120;

/**
 * POSIX SIGTERM signal number for graceful GStreamer subprocess shutdown.
 * @type {number}
 */
export const SIGTERM = 15;

/**
 * System theme fallback icon name if a bundled SVG icon cannot be resolved.
 * @type {string}
 */
export const FALLBACK_ICON_NAME = 'audio-volume-high-symbolic';

/**
 * Quick Settings submenu header title (translated at runtime via gettext).
 * @type {string}
 */
export const MENU_HEADER_TITLE = 'Generative Noise';

/**
 * Quick Settings submenu header subtitle (translated at runtime via gettext).
 * @type {string}
 */
export const MENU_HEADER_SUBTITLE = 'Select Profile';

/**
 * Trusted root-owned system locations for the GStreamer CLI binary.
 * Checked in order on demand to avoid resolving user-writable $PATH directories.
 * @type {ReadonlyArray<string>}
 */
export const TRUSTED_GST_PATHS = Object.freeze([
  '/usr/bin/gst-launch-1.0',
  '/bin/gst-launch-1.0',
  '/run/current-system/sw/bin/gst-launch-1.0',
  '/usr/local/bin/gst-launch-1.0',
]);

/**
 * Sanitized system PATH assigned to the GStreamer subprocess environment.
 * @type {string}
 */
export const SANITIZED_SUBPROCESS_PATH =
  '/usr/bin:/bin:/run/current-system/sw/bin';

/**
 * Expected GLib.VariantType for systemd-logind PrepareForSleep signals.
 * @type {GLib.VariantType}
 */
export const PREPARE_FOR_SLEEP_VARIANT_TYPE = new GLib.VariantType('(b)');

/**
 * Canonical list of supported algorithmic noise profiles and tone generators.
 * Labels are stored untranslated here and localized at runtime via gettext.
 * @type {ReadonlyArray<Readonly<{name: string, shortName: string, type: string}>>}
 */
export const NOISE_PROFILES = Object.freeze([
  Object.freeze({
    name: 'White Noise (Bright Hiss)',
    shortName: 'White Noise',
    type: 'white-noise',
  }),
  Object.freeze({
    name: 'Pink Noise (Balanced Rain)',
    shortName: 'Pink Noise',
    type: 'pink-noise',
  }),
  Object.freeze({
    name: 'Brown Noise (Deep Rumble)',
    shortName: 'Brown Noise',
    type: 'red-noise',
  }),
  Object.freeze({
    name: 'Blue Noise (High Hiss)',
    shortName: 'Blue Noise',
    type: 'blue-noise',
  }),
  Object.freeze({
    name: 'Gaussian Noise (Pure Static)',
    shortName: 'Gaussian Noise',
    type: 'gaussian-noise',
  }),
  Object.freeze({
    name: 'Pure Tone (Sine Wave 440Hz)',
    shortName: 'Pure Tone (Sine)',
    type: 'sine',
  }),
  Object.freeze({
    name: 'Retro Buzz (Square Wave)',
    shortName: 'Retro Buzz (Square)',
    type: 'square',
  }),
  Object.freeze({
    name: 'Synth Texture (Sawtooth Wave)',
    shortName: 'Synth Texture (Saw)',
    type: 'saw',
  }),
  Object.freeze({
    name: 'Soft Tone (Triangle Wave)',
    shortName: 'Soft Tone (Triangle)',
    type: 'triangle',
  }),
  Object.freeze({
    name: 'Rhythmic Ticks (Clock/Metronome)',
    shortName: 'Rhythmic Ticks',
    type: 'ticks',
  }),
]);

/**
 * Canonical list of user-selectable icon style variations and their bundled SVG filenames.
 * Labels are stored untranslated here and localized at runtime via gettext.
 * @type {ReadonlyArray<Readonly<{key: string, label: string, filename: string}>>}
 */
export const ICON_OPTIONS = Object.freeze([
  Object.freeze({
    key: 'medium-sharp',
    label: 'Equalizer Towers - Medium LED & Sharp Wave (Default)',
    filename: 'generative-noise-medium-sharp-symbolic.svg',
  }),
  Object.freeze({
    key: 'medium-wave',
    label: 'Equalizer Towers - Medium LED & Smooth Wave',
    filename: 'generative-noise-medium-wave-symbolic.svg',
  }),
  Object.freeze({
    key: 'compact-sharp',
    label: 'Equalizer Towers - Compact Micro & Sharp Wave',
    filename: 'generative-noise-compact-sharp-symbolic.svg',
  }),
  Object.freeze({
    key: 'compact-wave',
    label: 'Equalizer Towers - Compact Micro & Smooth Wave',
    filename: 'generative-noise-compact-wave-symbolic.svg',
  }),
  Object.freeze({
    key: 'solid-sharp',
    label: 'Solid Towers - Sharp Wave',
    filename: 'generative-noise-solid-sharp-symbolic.svg',
  }),
  Object.freeze({
    key: 'solid-centered',
    label: 'Solid Towers - Centered (No Baseline)',
    filename: 'generative-noise-solid-centered-symbolic.svg',
  }),
  Object.freeze({
    key: 'default',
    label: 'Minimal - Standard Symbolic (No Segments)',
    filename: 'generative-noise-symbolic.svg',
  }),
]);

/**
 * Prototype-safe lookup map associating icon style keys to their SVG filenames.
 * @type {Map<string, string>}
 */
export const ICON_MAP = new Map(
  ICON_OPTIONS.map((opt) => [opt.key, opt.filename])
);

/**
 * Whitelist set of valid icon style identifiers.
 * @type {Set<string>}
 */
export const VALID_ICON_STYLES = new Set(ICON_MAP.keys());

/**
 * Whitelist set of valid noise profile identifiers.
 * @type {Set<string>}
 */
export const VALID_NOISE_TYPES = new Set(NOISE_PROFILES.map((p) => p.type));

/**
 * Prototype-safe lookup map from noise type identifiers to abbreviated display names.
 * @type {Map<string, string>}
 */
export const NOISE_SHORT_NAMES = new Map(
  NOISE_PROFILES.map((p) => [p.type, p.shortName])
);

/**
 * Validates a noise profile type key against the canonical whitelist.
 * @param {unknown} rawType - Unvalidated noise profile candidate from GSettings or callers.
 * @returns {string} A whitelisted noise type key, falling back to DEFAULT_NOISE_TYPE.
 */
export function sanitizeNoiseType(rawType) {
  return typeof rawType === 'string' && VALID_NOISE_TYPES.has(rawType)
    ? rawType
    : DEFAULT_NOISE_TYPE;
}

/**
 * Validates an icon style key against the canonical whitelist.
 * @param {unknown} rawStyle - Unvalidated icon style candidate from GSettings or callers.
 * @returns {string} A whitelisted icon style key, falling back to DEFAULT_ICON_STYLE.
 */
export function sanitizeIconStyle(rawStyle) {
  return typeof rawStyle === 'string' && VALID_ICON_STYLES.has(rawStyle)
    ? rawStyle
    : DEFAULT_ICON_STYLE;
}

/**
 * Validates and clamps a volume multiplier into finite bounds [MIN_VOLUME, MAX_VOLUME].
 * Non-finite inputs (NaN, ±Infinity) and non-numbers fall back to DEFAULT_VOLUME.
 * Normalizes -0.0 to +0.0.
 * @param {unknown} rawVolume - Unvalidated volume candidate from GSettings or callers.
 * @returns {number} A finite volume multiplier within [0.0, 1.0].
 */
export function sanitizeVolume(rawVolume) {
  if (typeof rawVolume !== 'number' || !Number.isFinite(rawVolume)) {
    return DEFAULT_VOLUME;
  }
  const clamped = Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, rawVolume));
  return clamped === 0 ? 0 : clamped;
}

/**
 * Resolves a prototype-safe bundled SVG filename for an icon style key.
 * @param {unknown} styleKey - Unvalidated icon style key.
 * @returns {string} Validated SVG asset filename without path separators.
 */
export function resolveIconFilename(styleKey) {
  const safeStyle = sanitizeIconStyle(styleKey);
  return ICON_MAP.get(safeStyle) ?? ICON_MAP.get(DEFAULT_ICON_STYLE);
}

/**
 * Resolves a Gio.Icon instance for the requested icon style without blocking I/O.
 * Falls back to the standard themed audio icon if the extension directory cannot
 * resolve a Gio.File handle.
 * @param {Gio.File|null|undefined} extensionDir - Root directory handle for the extension.
 * @param {unknown} styleKey - Unvalidated icon style key.
 * @returns {Gio.Icon} A Gio.FileIcon for the bundled SVG or a Gio.ThemedIcon fallback.
 */
export function resolveIconGIcon(extensionDir, styleKey) {
  const filename = resolveIconFilename(styleKey);
  const iconFile =
    extensionDir?.resolve_relative_path?.(
      `icons/scalable/status/${filename}`
    ) ?? null;

  return iconFile
    ? new Gio.FileIcon({ file: iconFile })
    : Gio.icon_new_for_string(FALLBACK_ICON_NAME);
}

/**
 * Constructs a strictly validated GStreamer CLI argument vector for procedural audio.
 * Formats volume with toFixed(4) to avoid IEEE-754 precision artifacts reaching GStreamer.
 * @param {string} gstBinaryPath - Pinned absolute path to gst-launch-1.0.
 * @param {unknown} noiseType - Candidate noise profile identifier (sanitized against whitelist).
 * @param {unknown} volume - Candidate volume multiplier (sanitized and clamped to [0.0, 1.0]).
 * @returns {string[]} Explicit argv array safe for Gio.SubprocessLauncher.spawnv().
 * @throws {TypeError} If gstBinaryPath is not a non-empty string.
 */
export function buildGstArgv(gstBinaryPath, noiseType, volume) {
  if (typeof gstBinaryPath !== 'string' || gstBinaryPath.length === 0) {
    throw new TypeError('gstBinaryPath must be a non-empty string.');
  }

  const safeNoiseType = sanitizeNoiseType(noiseType);
  const safeVolume = sanitizeVolume(volume);

  return [
    gstBinaryPath,
    'audiotestsrc',
    `wave=${safeNoiseType}`,
    '!',
    'volume',
    `volume=${safeVolume.toFixed(4)}`,
    '!',
    'autoaudiosink',
  ];
}

/**
 * Validates and unpacks a systemd-logind PrepareForSleep D-Bus signal parameter tuple.
 * Guards against null or mistyped GVariant payloads before unpacking.
 * @param {GLib.Variant|null|undefined} parameters - Raw D-Bus signal parameters tuple.
 * @returns {boolean|null} Boolean sleep state if valid `(b)` tuple, otherwise null.
 */
export function parsePrepareForSleepVariant(parameters) {
  if (
    !parameters ||
    typeof parameters.is_of_type !== 'function' ||
    !parameters.is_of_type(PREPARE_FOR_SLEEP_VARIANT_TYPE)
  ) {
    return null;
  }

  const unpacked = parameters.deepUnpack();
  return Array.isArray(unpacked) && typeof unpacked[0] === 'boolean'
    ? unpacked[0]
    : null;
}
