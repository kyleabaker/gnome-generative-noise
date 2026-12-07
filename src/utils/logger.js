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

/**
 * Log prefix identifying journal entries emitted by this extension.
 * @type {string}
 */
const PREFIX = '[GnomeGenerativeNoise]';

/**
 * Strip ASCII/C1 control characters (including CR, LF, NUL, and ESC/ANSI sequences)
 * and cap log payload length to prevent journal/terminal escape injection.
 *
 * @param {*} value - Raw log payload.
 * @returns {string} Sanitized single-line string.
 * @private
 */
function sanitizeLogText(value) {
  return (
    String(value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .slice(0, 256)
  );
}

/**
 * Creates a conditional console logging method for the given console level.
 *
 * @param {'log' | 'debug' | 'info' | 'warn'} level - Console method name.
 * @returns {(isEnabled: boolean, message: *) => void} Gated logger function.
 * @private
 */
function createLogMethod(level) {
  return (isEnabled, message) => {
    if (!isEnabled) return;
    console[level](`${PREFIX} ${sanitizeLogText(message)}`);
  };
}

/**
 * Conditional console logger gated by the extension's `enable-logging` setting.
 */
export const logger = {
  log: createLogMethod('log'),
  debug: createLogMethod('debug'),
  info: createLogMethod('info'),
  warn: createLogMethod('warn'),

  /**
   * Writes a sanitized error entry to the console when logging is enabled.
   *
   * @param {boolean} isEnabled - Whether verbose logging is enabled.
   * @param {*} message - Primary error message payload.
   * @param {*} [exception=null] - Optional exception or error object to include.
   * @returns {void}
   */
  error: (isEnabled, message, exception = null) => {
    if (!isEnabled) return;
    const safeMessage = sanitizeLogText(message);
    if (exception !== null && exception !== undefined) {
      console.error(`${PREFIX} ${safeMessage}:\n${sanitizeLogText(exception)}`);
    } else {
      console.error(`${PREFIX} ${safeMessage}`);
    }
  },
};
