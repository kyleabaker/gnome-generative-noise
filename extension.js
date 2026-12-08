/**
 * @file extension.js
 * @brief Generative Noise - Quick Settings Integration & Extended Profiles
 * @description Coordinates extension lifecycle, GSettings synchronization, volume
 *              debouncing, user notifications, and teardown across the modular
 *              UI indicator, GStreamer stream manager, and login1 power monitor.
 */

import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
  DEFAULT_NOISE_SHORT_NAME,
  NOISE_SHORT_NAMES,
  VALID_ICON_STYLES,
  VALID_NOISE_TYPES,
  VOLUME_RESTART_DEBOUNCE_MS,
  resolveIconGIcon,
  sanitizeIconStyle,
  sanitizeNoiseType,
  sanitizeVolume,
} from './src/core/config.js';
import { AudioStreamManager } from './src/audio/streamManager.js';
import { SETTING_KEYS, createSettingsData } from './src/settings/data.js';
import { PowerMonitor } from './src/system/powerMonitor.js';
import { GenerativeNoiseIndicator } from './src/ui/indicator.js';
import { logger } from './src/utils/logger.js';

/**
 * @class GnomeGenerativeNoiseExtension
 * @brief Core extension lifecycle coordinator wiring GSettings, Quick Settings UI,
 *        procedural GStreamer playback, and suspend/resume hooks.
 */
export default class GnomeGenerativeNoiseExtension extends Extension {
  /**
   * Extension activation routine. Loads settings, registers the Quick Settings
   * indicator, binds configuration listeners, and starts power monitoring
   * without blocking main-thread I/O.
   *
   * @returns {void}
   */
  enable() {
    this._settings = this.getSettings();
    this._settingsData = createSettingsData(this._settings);

    // Initialize state flags and subsystem handles
    this._wasPlayingBeforeSleep = false;
    this._settingsChangedId = null;
    this._volumeRestartTimeoutId = null;
    this._indicator = null;
    this._streamManager = null;
    this._powerMonitor = null;

    // Validate and load persisted preferences via src/core/config.js
    this._currentIconStyle = sanitizeIconStyle(
      this._settingsData.ICON_STYLE.get()
    );
    this._customGIcon = this._resolveIcon(this._currentIconStyle);
    this._currentNoiseType = sanitizeNoiseType(
      this._settingsData.NOISE_TYPE.get()
    );
    this._currentVolume = sanitizeVolume(this._settingsData.VOLUME.get());
    this._currentNoiseName = this._getDisplayName(this._currentNoiseType);

    logger.info(
      this._isLoggingEnabled(),
      `Enabling extension (profile=${this._currentNoiseType}, volume=${this._currentVolume.toFixed(4)}, icon=${this._currentIconStyle}).`
    );

    this._streamManager = new AudioStreamManager({
      isLoggingEnabled: () => this._isLoggingEnabled(),
      onStateChanged: () => this._syncIndicator(),
      onError: (kind) => this._handleStreamError(kind),
    });

    // Register Quick Settings system indicator defensively
    this._indicator = new GenerativeNoiseIndicator({
      initialIcon: this._customGIcon,
      initialNoiseName: this._currentNoiseName,
      onToggle: () => this._togglePlayback(),
      onSelectProfile: (profileType) => {
        this._settingsData?.NOISE_TYPE.set(profileType);
      },
      isLoggingEnabled: () => this._isLoggingEnabled(),
      gettext: _,
    });
    if (Main.panel?.statusArea?.quickSettings?.addExternalIndicator) {
      Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    } else {
      logger.warn(
        this._isLoggingEnabled(),
        'Quick Settings panel is unavailable; indicator not registered.'
      );
    }
    this._syncIndicator();

    // Listen for GSettings configuration updates
    this._settingsChangedId = this._settings.connect(
      'changed',
      (_settings, key) => this._onSettingChanged(key)
    );

    // Setup system sleep/resume lifecycle hooks via logind D-Bus proxy
    this._powerMonitor = new PowerMonitor({
      isLoggingEnabled: () => this._isLoggingEnabled(),
      onSleep: () => this._onSystemSleep(),
      onWake: () => this._onSystemWake(),
    });
    this._powerMonitor.start();
  }

  /**
   * Checks whether verbose journal logging is currently enabled in GSettings.
   *
   * @returns {boolean} True when the `enable-logging` preference is active.
   * @private
   */
  _isLoggingEnabled() {
    return Boolean(this._settingsData?.ENABLE_LOGGING.get());
  }

  /**
   * Resolves a Gio.Icon reference from an icon style key without synchronous I/O.
   *
   * @param {string} styleKey - The configuration key for the icon style.
   * @returns {Gio.Icon} The resolved file or themed fallback icon instance.
   * @private
   */
  _resolveIcon(styleKey) {
    return resolveIconGIcon(this.dir, styleKey);
  }

  /**
   * Synchronizes the Quick Settings indicator and toggle UI with the current
   * playback state and active noise profile.
   *
   * @returns {void}
   * @private
   */
  _syncIndicator() {
    this._indicator?.updateIndicatorState(
      Boolean(this._streamManager?.isPlaying),
      this._currentNoiseName,
      this._currentNoiseType
    );
  }

  /**
   * Maps an internal noise profile type key to its localized abbreviated display name.
   *
   * @param {string} type - Machine identifier for the noise profile.
   * @returns {string} Localized abbreviated display title for space-constrained UI.
   * @private
   */
  _getDisplayName(type) {
    return _(NOISE_SHORT_NAMES.get(type) ?? DEFAULT_NOISE_SHORT_NAME);
  }

  /**
   * Handles reactive GSettings updates for profile, volume, icon style, and logging.
   *
   * @param {string} key - Modified GSettings key name.
   * @returns {void}
   * @private
   */
  _onSettingChanged(key) {
    switch (key) {
      case SETTING_KEYS.NOISE_TYPE:
        this._onNoiseTypeSettingChanged();
        break;
      case SETTING_KEYS.VOLUME:
        this._onVolumeSettingChanged();
        break;
      case SETTING_KEYS.ICON_STYLE:
        this._onIconStyleSettingChanged();
        break;
      case SETTING_KEYS.ENABLE_LOGGING:
        logger.info(this._isLoggingEnabled(), 'Verbose debug logging enabled.');
        break;
      default:
        break;
    }
  }

  /**
   * Applies an updated `noise-type` GSettings value when valid.
   *
   * @returns {void}
   * @private
   */
  _onNoiseTypeSettingChanged() {
    const newType = this._settingsData.NOISE_TYPE.get();
    if (!VALID_NOISE_TYPES.has(newType)) {
      logger.warn(
        this._isLoggingEnabled(),
        `Ignoring invalid noise-type value "${newType}".`
      );
      return;
    }

    this._currentNoiseType = newType;
    this._currentNoiseName = this._getDisplayName(this._currentNoiseType);
    logger.debug(
      this._isLoggingEnabled(),
      `Noise profile changed to "${newType}".`
    );
    if (this._streamManager?.isPlaying) {
      this._startAudioStream();
    } else {
      this._syncIndicator();
    }
  }

  /**
   * Applies an updated `volume` GSettings value when finite and schedules a
   * debounced stream restart if playback is active.
   *
   * @returns {void}
   * @private
   */
  _onVolumeSettingChanged() {
    const newVol = this._settingsData.VOLUME.get();
    if (typeof newVol !== 'number' || !Number.isFinite(newVol)) {
      logger.warn(
        this._isLoggingEnabled(),
        `Ignoring non-finite volume value "${newVol}".`
      );
      return;
    }

    this._currentVolume = sanitizeVolume(newVol);
    logger.debug(
      this._isLoggingEnabled(),
      `Volume changed to ${this._currentVolume.toFixed(4)}.`
    );
    if (this._streamManager?.isPlaying) {
      this._scheduleVolumeRestart();
    }
  }

  /**
   * Applies an updated `icon-style` GSettings value when valid.
   *
   * @returns {void}
   * @private
   */
  _onIconStyleSettingChanged() {
    const newStyle = this._settingsData.ICON_STYLE.get();
    if (!VALID_ICON_STYLES.has(newStyle)) {
      logger.warn(
        this._isLoggingEnabled(),
        `Ignoring invalid icon-style value "${newStyle}".`
      );
      return;
    }

    this._currentIconStyle = newStyle;
    this._customGIcon = this._resolveIcon(newStyle);
    this._indicator?.updateIcon(this._customGIcon);
    logger.debug(
      this._isLoggingEnabled(),
      `Icon style changed to "${newStyle}".`
    );
  }

  /**
   * Cancels any pending debounced volume-restart timeout source.
   *
   * @returns {void}
   * @private
   */
  _clearVolumeRestartTimeout() {
    if (this._volumeRestartTimeoutId) {
      GLib.Source.remove(this._volumeRestartTimeoutId);
      this._volumeRestartTimeoutId = null;
    }
  }

  /**
   * Debounces restarting the active audio stream when the volume slider changes.
   *
   * @returns {void}
   * @private
   */
  _scheduleVolumeRestart() {
    this._clearVolumeRestartTimeout();
    this._volumeRestartTimeoutId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      VOLUME_RESTART_DEBOUNCE_MS,
      () => {
        this._volumeRestartTimeoutId = null;
        if (this._streamManager?.isPlaying) {
          logger.debug(
            this._isLoggingEnabled(),
            'Restarting audio stream after volume change debounce.'
          );
          this._startAudioStream();
        }
        return GLib.SOURCE_REMOVE;
      }
    );
  }

  /**
   * Displays a localized desktop error notification for stream startup failures.
   *
   * @param {'missing-binary' | 'spawn-failed'} kind - Categorized failure reason.
   * @returns {void}
   * @private
   */
  _handleStreamError(kind) {
    if (kind === 'missing-binary') {
      Main.notifyError(
        _('Generative Noise'),
        _(
          'GStreamer tool "gst-launch-1.0" is missing. Please install gstreamer1.0-tools.'
        )
      );
    } else {
      Main.notifyError(
        _('Generative Noise'),
        _('Could not initialize procedural audio stream.')
      );
    }
  }

  /**
   * Toggles audio stream playback state between playing and stopped.
   *
   * @returns {void}
   * @private
   */
  _togglePlayback() {
    this._wasPlayingBeforeSleep = false;
    const isPlaying = Boolean(this._streamManager?.isPlaying);
    logger.debug(
      this._isLoggingEnabled(),
      `Toggling playback (currently ${isPlaying ? 'playing' : 'stopped'}).`
    );
    if (!isPlaying) {
      this._startAudioStream();
    } else {
      this._stopAudioStream();
    }
  }

  /**
   * Clears any pending debounce timer and starts procedural audio playback.
   *
   * @returns {void}
   * @private
   */
  _startAudioStream() {
    this._clearVolumeRestartTimeout();
    if (!this._indicator || !this._streamManager) {
      return;
    }
    this._streamManager.start(this._currentNoiseType, this._currentVolume);
  }

  /**
   * Clears any pending debounce timer and stops procedural audio playback.
   *
   * @param {boolean} [forceImmediate=false] - Whether to force-kill via `SIGKILL`.
   * @param {boolean} [syncUi=true] - Whether to update the Quick Settings indicator.
   * @returns {void}
   * @private
   */
  _stopAudioStream(forceImmediate = false, syncUi = true) {
    this._clearVolumeRestartTimeout();
    this._streamManager?.stop(forceImmediate, syncUi);
  }

  /**
   * Pauses active playback when the system enters sleep/suspend.
   *
   * @returns {void}
   * @private
   */
  _onSystemSleep() {
    if (this._streamManager?.isPlaying) {
      logger.info(
        this._isLoggingEnabled(),
        'System entering sleep; pausing active audio stream.'
      );
      this._stopAudioStream();
      this._wasPlayingBeforeSleep = true;
    }
  }

  /**
   * Resumes playback upon system wake if audio was active prior to sleep.
   *
   * @returns {void}
   * @private
   */
  _onSystemWake() {
    if (this._wasPlayingBeforeSleep) {
      logger.info(
        this._isLoggingEnabled(),
        'System resumed from sleep; restarting audio stream.'
      );
      this._wasPlayingBeforeSleep = false;
      this._startAudioStream();
    }
  }

  /**
   * Extension deactivation routine. Stops audio playback, disconnects settings
   * listeners, unbinds power management, and destroys UI elements unconditionally.
   *
   * @returns {void}
   */
  disable() {
    const loggingEnabled = this._isLoggingEnabled();
    logger.info(loggingEnabled, 'Disabling extension.');

    this._clearVolumeRestartTimeout();

    this._powerMonitor?.destroy();
    this._powerMonitor = null;

    this._streamManager?.destroy();
    this._streamManager = null;

    this._indicator?.destroy();
    this._indicator = null;

    if (this._settings && this._settingsChangedId) {
      this._settings.disconnect(this._settingsChangedId);
    }
    this._settingsChangedId = null;
    this._settingsData = null;
    this._settings = null;

    this._customGIcon = null;
    this._currentIconStyle = null;
    this._currentNoiseType = null;
    this._currentNoiseName = null;
    this._currentVolume = null;
    this._wasPlayingBeforeSleep = false;

    logger.debug(loggingEnabled, 'Extension disabled and resources cleared.');
  }
}
