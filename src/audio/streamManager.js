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
 * @file src/audio/streamManager.js
 * @brief Supervised GStreamer subprocess manager for procedural audio synthesis.
 * @description Shell- and GTK-independent module handling trusted binary lookup,
 *              sanitized Gio.SubprocessLauncher execution, async exit reaping
 *              with Gio.Cancellable stale-callback guards, and safe shutdown.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {
  SANITIZED_SUBPROCESS_PATH,
  SIGTERM,
  TRUSTED_GST_PATHS,
  VALID_NOISE_TYPES,
  buildGstArgv,
  sanitizeVolume,
} from '../core/config.js';
import { logger } from '../utils/logger.js';

/**
 * @class AudioStreamManager
 * @brief Manages the lifecycle of the active `gst-launch-1.0` subprocess.
 */
export class AudioStreamManager {
  /**
   * Initializes the audio stream manager without performing synchronous I/O.
   *
   * @param {object} [options={}] - Lifecycle callback and lookup options.
   * @param {() => boolean} [options.isLoggingEnabled] - Returns whether verbose logging is enabled.
   * @param {(isPlaying: boolean) => void} [options.onStateChanged] - Called when playback state changes.
   * @param {(kind: 'missing-binary' | 'spawn-failed', error: Error | null) => void} [options.onError] - Called when startup fails.
   * @param {ReadonlyArray<string>} [options.trustedGstPaths] - Candidate absolute paths to `gst-launch-1.0`.
   */
  constructor({
    isLoggingEnabled,
    onStateChanged,
    onError,
    trustedGstPaths = TRUSTED_GST_PATHS,
  } = {}) {
    this._isLoggingEnabled =
      typeof isLoggingEnabled === 'function' ? isLoggingEnabled : () => false;
    this._onStateChanged =
      typeof onStateChanged === 'function' ? onStateChanged : null;
    this._onError = typeof onError === 'function' ? onError : null;
    this._trustedGstPaths = Array.isArray(trustedGstPaths)
      ? trustedGstPaths
      : TRUSTED_GST_PATHS;

    this._isPlaying = false;
    this._subprocess = null;
    this._gstBinaryPath = null;
    this._waitCancellable = null;
    this._destroyed = false;
  }

  /**
   * Whether a procedural audio subprocess is currently active.
   *
   * @returns {boolean} True when audio playback is active.
   */
  get isPlaying() {
    return this._isPlaying;
  }

  /**
   * Resolves and caches a trusted absolute path to `gst-launch-1.0` on demand.
   * Avoids synchronous `$PATH` probing during startup and prevents execution
   * of binaries placed in user-writable `$PATH` directories.
   *
   * @returns {string|null} Absolute path to `gst-launch-1.0`, or null if unavailable.
   * @private
   */
  _resolveGstBinary() {
    if (this._gstBinaryPath) {
      return this._gstBinaryPath;
    }

    for (const candidate of this._trustedGstPaths) {
      if (GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE)) {
        this._gstBinaryPath = candidate;
        logger.debug(
          this._isLoggingEnabled(),
          `Resolved GStreamer binary at ${candidate}.`
        );
        return candidate;
      }
    }

    return null;
  }

  /**
   * Spawns a GStreamer subprocess via `Gio.SubprocessLauncher` using a pinned
   * trusted binary path and sanitized environment to generate procedural audio.
   * Any existing active stream is terminated first.
   *
   * @param {string} noiseType - Whitelisted procedural noise profile identifier.
   * @param {number} volume - Audio volume multiplier within `[0.0, 1.0]`.
   * @returns {boolean} True if the subprocess was launched, otherwise false.
   */
  start(noiseType, volume) {
    this.stop(false, false);

    if (this._destroyed) {
      return false;
    }

    try {
      const gstBinaryPath = this._resolveGstBinary();
      if (!gstBinaryPath) {
        logger.error(
          this._isLoggingEnabled(),
          'Trusted gst-launch-1.0 binary not found.'
        );
        this._onError?.('missing-binary', null);
        this.stop(true, true);
        return false;
      }

      // Defense-in-depth: re-validate noise type and volume against canonical
      // whitelists and finite bounds immediately before constructing argv
      if (!VALID_NOISE_TYPES.has(noiseType)) {
        throw new Error(
          `Noise type "${noiseType}" failed whitelist validation.`
        );
      }

      const safeVolume = sanitizeVolume(volume);
      const argv = buildGstArgv(gstBinaryPath, noiseType, safeVolume);

      logger.info(
        this._isLoggingEnabled(),
        `Starting audio stream (profile=${noiseType}, volume=${safeVolume.toFixed(4)}).`
      );

      const launcher = Gio.SubprocessLauncher.new(
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
      );
      launcher.setenv('PATH', SANITIZED_SUBPROCESS_PATH, true);
      this._subprocess = launcher.spawnv(argv);

      this._isPlaying = true;
      this._onStateChanged?.(true);

      // Monitor subprocess lifecycle asynchronously with cancellation support
      const activeSubprocess = this._subprocess;
      const waitCancellable = new Gio.Cancellable();
      this._waitCancellable = waitCancellable;
      activeSubprocess.wait_async(waitCancellable, (proc, result) => {
        try {
          proc.wait_finish(result);
        } catch (e) {
          if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
            return;
          }
          // Subprocess was already reaped or wait failed
          logger.debug(
            this._isLoggingEnabled(),
            `Subprocess wait completed with error: ${e.message}`
          );
        }

        // Only update state if this subprocess is still the active one;
        // a newer stream may have already replaced it during profile switching
        if (
          !this._destroyed &&
          !waitCancellable.is_cancelled() &&
          this._subprocess === activeSubprocess
        ) {
          this._subprocess = null;
          if (this._waitCancellable === waitCancellable) {
            this._waitCancellable = null;
          }
          this._onProcessExited(this._formatExitDescription(proc));
        }
      });

      return true;
    } catch (e) {
      logger.error(this._isLoggingEnabled(), 'Stream execution failed', e);
      this._onError?.('spawn-failed', e);
      this.stop(true, true);
      return false;
    }
  }

  /**
   * Formats a terminated subprocess's exit code or signal into a safe log label.
   *
   * @param {Gio.Subprocess} proc - Reaped subprocess handle.
   * @returns {string} Human-readable exit code or termination signal summary.
   * @private
   */
  _formatExitDescription(proc) {
    if (proc.get_if_exited()) {
      return `code ${proc.get_exit_status()}`;
    }
    if (proc.get_if_signaled()) {
      return `signal ${proc.get_term_sig()}`;
    }
    return 'signal unknown';
  }

  /**
   * Handles asynchronous exit events from the active GStreamer subprocess.
   *
   * @param {string} exitDescription - Human-readable exit code or termination signal summary.
   * @returns {void}
   * @private
   */
  _onProcessExited(exitDescription) {
    if (this._destroyed) {
      return;
    }
    logger.debug(
      this._isLoggingEnabled(),
      `Process exited (${exitDescription}).`
    );
    this._isPlaying = false;
    this._onStateChanged?.(false);
  }

  /**
   * Terminates the active GStreamer subprocess via direct `SIGTERM` delivery
   * (or immediate `SIGKILL` via `force_exit()` when `forceImmediate` is true).
   *
   * @param {boolean} [forceImmediate=false] - Whether to force-kill via `SIGKILL` immediately.
   * @param {boolean} [notify=true] - Whether to invoke `onStateChanged(false)` after stopping.
   * @returns {void}
   */
  stop(forceImmediate = false, notify = true) {
    if (this._waitCancellable) {
      this._waitCancellable.cancel();
      this._waitCancellable = null;
    }

    if (this._subprocess) {
      const procToStop = this._subprocess;
      this._subprocess = null;
      logger.info(
        this._isLoggingEnabled(),
        `Stopping audio stream via ${forceImmediate ? 'SIGKILL' : 'SIGTERM'}.`
      );
      try {
        if (forceImmediate) {
          procToStop.force_exit();
        } else {
          procToStop.send_signal(SIGTERM);
        }
      } catch (e) {
        // Process may have already exited naturally before signal delivery
        logger.debug(
          this._isLoggingEnabled(),
          `Signal delivery note: ${e.message}`
        );
      }
    }

    this._isPlaying = false;
    if (notify && !this._destroyed) {
      this._onStateChanged?.(false);
    }
  }

  /**
   * Force-terminates any active subprocess, cancels async waits, and releases callbacks.
   * Safe to call multiple times.
   *
   * @returns {void}
   */
  destroy() {
    this._destroyed = true;
    this.stop(true, false);
    this._gstBinaryPath = null;
    this._onStateChanged = null;
    this._onError = null;
  }
}
