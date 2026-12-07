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
 * @file src/system/powerMonitor.js
 * @brief Asynchronous systemd-logind PrepareForSleep D-Bus listener.
 * @description Shell- and GTK-independent module that monitors system suspend
 *              and resume transitions via `org.freedesktop.login1.Manager`
 *              with strict GVariant validation and `Gio.Cancellable` lifecycle guards.
 */

import Gio from 'gi://Gio';
import { parsePrepareForSleepVariant } from '../core/config.js';
import { logger } from '../utils/logger.js';

/**
 * @class PowerMonitor
 * @brief Watches `org.freedesktop.login1` `PrepareForSleep` D-Bus signals.
 */
export class PowerMonitor {
  /**
   * Creates a power state monitor instance. Call `start()` to attach asynchronously.
   *
   * @param {object} [options={}] - Sleep/wake callbacks and logging gate.
   * @param {() => boolean} [options.isLoggingEnabled] - Returns whether verbose logging is enabled.
   * @param {() => void} [options.onSleep] - Invoked when the system enters sleep/suspend.
   * @param {() => void} [options.onWake] - Invoked when the system resumes from sleep/suspend.
   */
  constructor({ isLoggingEnabled, onSleep, onWake } = {}) {
    this._isLoggingEnabled =
      typeof isLoggingEnabled === 'function' ? isLoggingEnabled : () => false;
    this._onSleep = typeof onSleep === 'function' ? onSleep : null;
    this._onWake = typeof onWake === 'function' ? onWake : null;

    this._loginProxy = null;
    this._prepareForSleepId = null;
    this._proxyCreationCancellable = null;
    this._destroyed = false;
  }

  /**
   * Initiates asynchronous system D-Bus proxy construction for `org.freedesktop.login1`
   * without blocking the GNOME Shell compositor main thread.
   *
   * @returns {void}
   */
  start() {
    if (this._destroyed) {
      return;
    }

    try {
      if (this._proxyCreationCancellable) {
        this._proxyCreationCancellable.cancel();
      }
      const cancellable = new Gio.Cancellable();
      this._proxyCreationCancellable = cancellable;
      Gio.DBusProxy.new_for_bus(
        Gio.BusType.SYSTEM,
        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES |
          Gio.DBusProxyFlags.DO_NOT_AUTO_START,
        null,
        'org.freedesktop.login1',
        '/org/freedesktop/login1',
        'org.freedesktop.login1.Manager',
        cancellable,
        (_source, result) => {
          try {
            const proxy = Gio.DBusProxy.new_for_bus_finish(result);

            // Guard: monitor may have been destroyed or restarted during async construction
            if (
              this._destroyed ||
              cancellable.is_cancelled() ||
              this._proxyCreationCancellable !== cancellable
            ) {
              return;
            }

            this._disconnectProxy();
            this._loginProxy = proxy;
            logger.debug(
              this._isLoggingEnabled(),
              'Connected to login1 PrepareForSleep D-Bus signal.'
            );
            this._prepareForSleepId = this._loginProxy.connect(
              'g-signal',
              (_proxy, _senderName, signalName, parameters) => {
                if (signalName !== 'PrepareForSleep') {
                  return;
                }
                const isSleeping = parsePrepareForSleepVariant(parameters);
                if (isSleeping === null) {
                  logger.warn(
                    this._isLoggingEnabled(),
                    'Ignoring malformed PrepareForSleep D-Bus signal payload.'
                  );
                  return;
                }
                if (isSleeping) {
                  this._onSleep?.();
                } else {
                  this._onWake?.();
                }
              }
            );
          } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
              return;
            }
            logger.warn(
              this._isLoggingEnabled(),
              `Could not bind to login1 power manager: ${e.message}`
            );
          }
        }
      );
    } catch (e) {
      logger.warn(
        this._isLoggingEnabled(),
        `Could not initiate login1 proxy creation: ${e.message}`
      );
    }
  }

  /**
   * Disconnects any currently attached `g-signal` handler and clears the proxy handle.
   *
   * @returns {void}
   * @private
   */
  _disconnectProxy() {
    if (this._prepareForSleepId && this._loginProxy) {
      try {
        this._loginProxy.disconnect(this._prepareForSleepId);
      } catch {
        // Suppress errors during teardown if proxy was already invalidated
      }
    }
    this._prepareForSleepId = null;
    this._loginProxy = null;
  }

  /**
   * Cancels in-flight proxy creation, disconnects D-Bus signals, and clears callbacks.
   * Safe to call multiple times.
   *
   * @returns {void}
   */
  destroy() {
    this._destroyed = true;

    if (this._proxyCreationCancellable) {
      this._proxyCreationCancellable.cancel();
      this._proxyCreationCancellable = null;
    }

    this._disconnectProxy();
    this._onSleep = null;
    this._onWake = null;
  }
}
