/**
 * @file extension.js
 * @brief Generative Noise - Quick Settings Integration & Extended Profiles
 * @description Integrates procedural noise generation natively into the GNOME Shell
 *              Quick Settings menu with a comprehensive library of algorithmic sound profiles
 *              and customizable status icon variations.
 */

import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {
  Extension,
  gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
  DEFAULT_NOISE_SHORT_NAME,
  MENU_HEADER_SUBTITLE,
  MENU_HEADER_TITLE,
  NOISE_PROFILES,
  NOISE_SHORT_NAMES,
  SANITIZED_SUBPROCESS_PATH,
  SIGTERM,
  TRUSTED_GST_PATHS,
  VALID_ICON_STYLES,
  VALID_NOISE_TYPES,
  VOLUME_RESTART_DEBOUNCE_MS,
  buildGstArgv,
  parsePrepareForSleepVariant,
  resolveIconGIcon,
  sanitizeIconStyle,
  sanitizeNoiseType,
  sanitizeVolume,
} from './core/config.js';
import { SETTING_KEYS, createSettingsData } from './src/settings/data.js';
import { logger } from './src/utils/logger.js';

/**
 * Namespaced CSS class applied to the active noise profile menu item.
 * @type {string}
 */
const ACTIVE_PROFILE_STYLE_CLASS = 'generative-noise-active-profile';

/**
 * @class GenerativeNoiseToggle
 * @brief Quick settings menu toggle component representing the noise generator state.
 */
const GenerativeNoiseToggle = GObject.registerClass(
  {
    GTypeName: 'GenerativeNoiseToggle',
  },
  class GenerativeNoiseToggle extends QuickSettings.QuickMenuToggle {
    /**
     * Initializes the quick menu toggle item, binds click events, and constructs the submenu.
     * @param {GnomeGenerativeNoiseExtension} extension - Reference to the main extension instance.
     * @returns {void}
     * @private
     */
    _init(extension) {
      super._init({
        title: extension._currentNoiseName,
        gicon: extension._customGIcon,
        toggleMode: true,
        accessibleName: _('Generative Noise'),
      });

      this._extension = extension;

      /**
       * Tracks the signal handler IDs and actor reference attached to the submenu
       * header icon, ensuring safe disconnection before header updates and teardown.
       * @type {number|null}
       * @private
       */
      this._headerIconSignalId = null;
      this._headerIconTouchSignalId = null;
      this._headerIconActor = null;

      // Connect main toggle click to playback switching workflow
      this.connectObject(
        'clicked',
        () => {
          this._extension?._togglePlayback();
        },
        this
      );

      // Build the native submenu header with current icon and localized branding
      this.menu.setHeader(
        extension._customGIcon,
        _(MENU_HEADER_TITLE),
        _(MENU_HEADER_SUBTITLE)
      );

      // Make the submenu header icon interactive to toggle playback on/off
      this._connectHeaderIcon();

      /**
       * Prototype-safe map of noise type identifiers to their PopupMenuItem instances.
       * @type {Map<string, PopupMenu.PopupMenuItem>}
       * @private
       */
      this._menuItems = new Map();

      // Populate submenu options from the canonical profiles constant
      NOISE_PROFILES.forEach((profile) => {
        const menuItem = new PopupMenu.PopupMenuItem(_(profile.name));

        menuItem.connectObject(
          'activate',
          () => {
            logger.debug(
              this._extension?._isLoggingEnabled() ?? false,
              `Menu item activated for profile "${profile.type}".`
            );
            this._extension?._settingsData?.NOISE_TYPE.set(profile.type);
          },
          this
        );
        this.menu.addMenuItem(menuItem);
        this._menuItems.set(profile.type, menuItem);
      });
    }

    /**
     * Connects primary click and touch handlers to the submenu header icon for playback toggling.
     * Disconnects any previously attached handlers to prevent signal accumulation.
     * @returns {void}
     * @private
     */
    _connectHeaderIcon() {
      this._disconnectHeaderIcon();
      if (this.menu?._headerIcon) {
        const actor = this.menu._headerIcon;
        actor.reactive = true;
        actor.track_hover = true;
        actor.accessible_name = _('Toggle Generative Noise Playback');
        this._headerIconActor = actor;
        this._headerIconSignalId = actor.connect(
          'button-release-event',
          (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY) {
              return Clutter.EVENT_PROPAGATE;
            }
            this._extension?._togglePlayback();
            return Clutter.EVENT_STOP;
          }
        );
        this._headerIconTouchSignalId = actor.connect(
          'touch-event',
          (_actor, event) => {
            if (event.type() !== Clutter.EventType.TOUCH_END) {
              return Clutter.EVENT_PROPAGATE;
            }
            this._extension?._togglePlayback();
            return Clutter.EVENT_STOP;
          }
        );
      }
    }

    /**
     * Disconnects the current header icon click and touch handlers if attached.
     * @returns {void}
     * @private
     */
    _disconnectHeaderIcon() {
      if (this._headerIconActor) {
        if (this._headerIconSignalId !== null) {
          this._headerIconActor.disconnect(this._headerIconSignalId);
          this._headerIconSignalId = null;
        }
        if (this._headerIconTouchSignalId !== null) {
          this._headerIconActor.disconnect(this._headerIconTouchSignalId);
          this._headerIconTouchSignalId = null;
        }
        this._headerIconActor = null;
      }
    }

    /**
     * Updates the toggle button and submenu header icons dynamically.
     * @param {Gio.Icon} gicon - The new GIcon instance to apply.
     * @returns {void}
     */
    updateIcon(gicon) {
      this.gicon = gicon;
      if (this.menu) {
        this._disconnectHeaderIcon();
        this.menu.setHeader(
          gicon,
          _(MENU_HEADER_TITLE),
          _(MENU_HEADER_SUBTITLE)
        );
        this._connectHeaderIcon();
      }
    }

    /**
     * Updates the toggle button state, native menu ornaments, and active styling.
     * @param {boolean} isPlaying - Current audio stream execution status.
     * @param {string} noiseName - Localized display name of the active noise profile.
     * @param {string} noiseType - Machine-readable identifier of the active profile.
     * @returns {void}
     */
    updateState(isPlaying, noiseName, noiseType) {
      this.checked = isPlaying;
      this.title = noiseName;

      // Refresh submenu check ornaments and active styling classes
      for (const [type, item] of this._menuItems.entries()) {
        if (item) {
          const isActive = type === noiseType;
          item.setOrnament(
            isActive ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE
          );
          if (isActive) {
            item.add_style_class_name(ACTIVE_PROFILE_STYLE_CLASS);
          } else {
            item.remove_style_class_name(ACTIVE_PROFILE_STYLE_CLASS);
          }
        }
      }
    }

    /**
     * Cleans up signal handlers, menu references, and extension pointers on destruction.
     * @returns {void}
     */
    destroy() {
      this._disconnectHeaderIcon();
      this._menuItems.clear();
      super.destroy();
      this._extension = null;
    }
  }
);

/**
 * @class GenerativeNoiseIndicator
 * @brief Manages the top panel system tray indicator and links it with the Quick Settings menu.
 */
const GenerativeNoiseIndicator = GObject.registerClass(
  {
    GTypeName: 'GenerativeNoiseIndicator',
  },
  class GenerativeNoiseIndicator extends QuickSettings.SystemIndicator {
    /**
     * Initializes the status indicator and instantiates the managed QuickToggle.
     * @param {GnomeGenerativeNoiseExtension} extension - Reference to the main extension instance.
     * @returns {void}
     * @private
     */
    _init(extension) {
      super._init();

      // Create the top panel status tray icon
      this._indicator = this._addIndicator();
      this._indicator.gicon = extension._customGIcon;
      this._indicator.visible = false; // Hidden when inactive, visible during playback

      // Instantiate quick toggle and push to managed items array
      this.quickToggle = new GenerativeNoiseToggle(extension);
      this.quickSettingsItems.push(this.quickToggle);
    }

    /**
     * Updates icon instances across both the top panel indicator and quick toggle.
     * @param {Gio.Icon} gicon - The resolved file or themed icon instance to apply.
     * @returns {void}
     */
    updateIcon(gicon) {
      if (this._indicator) {
        this._indicator.gicon = gicon;
      }
      if (this.quickToggle) {
        this.quickToggle.updateIcon(gicon);
      }
    }

    /**
     * Synchronizes overall indicator visibility and toggle state.
     * @param {boolean} isPlaying - Playback active state.
     * @param {string} noiseName - Selected noise profile localized display name.
     * @param {string} noiseType - Selected noise profile key.
     * @returns {void}
     */
    updateIndicatorState(isPlaying, noiseName, noiseType) {
      this.quickToggle?.updateState(isPlaying, noiseName, noiseType);
      if (this._indicator) {
        this._indicator.visible = isPlaying;
      }
    }

    /**
     * Cleans up quick settings items upon destruction.
     * @returns {void}
     */
    destroy() {
      this.quickSettingsItems.forEach((item) => item.destroy());
      this.quickToggle = null;
      this._indicator = null;
      super.destroy();
    }
  }
);

/**
 * @class GnomeGenerativeNoiseExtension
 * @brief Core extension lifecycle manager handling GStreamer subprocesses, GSettings bindings,
 *        and system power hooks.
 */
export default class GnomeGenerativeNoiseExtension extends Extension {
  /**
   * Extension activation routine. Loads settings, binds event listeners,
   * and registers the Quick Settings indicator without blocking main-thread I/O.
   * @returns {void}
   */
  enable() {
    this._settings = this.getSettings();
    this._settingsData = createSettingsData(this._settings);

    // Resolve user icon style preference with fallback validation
    this._currentIconStyle = sanitizeIconStyle(
      this._settingsData.ICON_STYLE.get()
    );
    this._customGIcon = this._resolveIcon(this._currentIconStyle);

    // Initialize state flags and resource handles
    this._isPlaying = false;
    this._subprocess = null;
    this._gstBinaryPath = null;
    this._waitCancellable = null;
    this._wasPlayingBeforeSleep = false;
    this._loginProxy = null;
    this._prepareForSleepId = null;
    this._settingsChangedId = null;
    this._proxyCreationCancellable = null;
    this._volumeRestartTimeoutId = null;

    // Validate and load noise profile type and volume bounds via core/config.js
    this._currentNoiseType = sanitizeNoiseType(
      this._settingsData.NOISE_TYPE.get()
    );
    this._currentVolume = sanitizeVolume(this._settingsData.VOLUME.get());
    this._currentNoiseName = this._getDisplayName(this._currentNoiseType);

    logger.info(
      this._isLoggingEnabled(),
      `Enabling extension (profile=${this._currentNoiseType}, volume=${this._currentVolume.toFixed(4)}, icon=${this._currentIconStyle}).`
    );

    // Register Quick Settings system indicator defensively
    this._indicator = new GenerativeNoiseIndicator(this);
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
      (_settings, key) => {
        if (key === SETTING_KEYS.NOISE_TYPE) {
          const newType = this._settingsData.NOISE_TYPE.get();
          if (VALID_NOISE_TYPES.has(newType)) {
            this._currentNoiseType = newType;
            this._currentNoiseName = this._getDisplayName(
              this._currentNoiseType
            );
            logger.debug(
              this._isLoggingEnabled(),
              `Noise profile changed to "${newType}".`
            );
            if (this._isPlaying) {
              this._startAudioStream();
            } else {
              this._syncIndicator();
            }
          } else {
            logger.warn(
              this._isLoggingEnabled(),
              `Ignoring invalid noise-type value "${newType}".`
            );
          }
        } else if (key === SETTING_KEYS.VOLUME) {
          const newVol = this._settingsData.VOLUME.get();
          if (typeof newVol === 'number' && Number.isFinite(newVol)) {
            this._currentVolume = sanitizeVolume(newVol);
            logger.debug(
              this._isLoggingEnabled(),
              `Volume changed to ${this._currentVolume.toFixed(4)}.`
            );
            if (this._isPlaying) {
              if (this._volumeRestartTimeoutId) {
                GLib.Source.remove(this._volumeRestartTimeoutId);
              }
              this._volumeRestartTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                VOLUME_RESTART_DEBOUNCE_MS,
                () => {
                  this._volumeRestartTimeoutId = null;
                  if (this._isPlaying) {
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
          } else {
            logger.warn(
              this._isLoggingEnabled(),
              `Ignoring non-finite volume value "${newVol}".`
            );
          }
        } else if (key === SETTING_KEYS.ICON_STYLE) {
          const newStyle = this._settingsData.ICON_STYLE.get();
          if (VALID_ICON_STYLES.has(newStyle)) {
            this._currentIconStyle = newStyle;
            this._customGIcon = this._resolveIcon(newStyle);
            this._indicator?.updateIcon(this._customGIcon);
            logger.debug(
              this._isLoggingEnabled(),
              `Icon style changed to "${newStyle}".`
            );
          } else {
            logger.warn(
              this._isLoggingEnabled(),
              `Ignoring invalid icon-style value "${newStyle}".`
            );
          }
        } else if (key === SETTING_KEYS.ENABLE_LOGGING) {
          logger.info(
            this._isLoggingEnabled(),
            'Verbose debug logging enabled.'
          );
        }
      }
    );

    // Setup system sleep/resume lifecycle hooks via logind D-Bus proxy
    this._setupPowerManagerListener();
  }

  /**
   * Checks whether verbose journal logging is currently enabled in GSettings.
   * @returns {boolean} True when the `enable-logging` preference is active.
   * @private
   */
  _isLoggingEnabled() {
    return Boolean(this._settingsData?.ENABLE_LOGGING.get());
  }

  /**
   * Resolves a Gio.Icon reference from an icon style key without synchronous I/O.
   * @param {string} styleKey - The configuration key for the icon style.
   * @returns {Gio.Icon} The resolved file or themed fallback icon instance.
   * @private
   */
  _resolveIcon(styleKey) {
    return resolveIconGIcon(this.dir, styleKey);
  }

  /**
   * Resolves and caches a trusted absolute path to gst-launch-1.0 on demand.
   * Avoids synchronous $PATH probing during enable() and prevents execution
   * of binaries placed in user-writable $PATH directories.
   * @returns {string|null} Absolute path to gst-launch-1.0, or null if unavailable.
   * @private
   */
  _resolveGstBinary() {
    if (this._gstBinaryPath) {
      return this._gstBinaryPath;
    }

    for (const candidate of TRUSTED_GST_PATHS) {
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
   * Synchronizes the Quick Settings indicator and toggle UI with the current
   * playback state and active noise profile.
   * @returns {void}
   * @private
   */
  _syncIndicator() {
    this._indicator?.updateIndicatorState(
      this._isPlaying,
      this._currentNoiseName,
      this._currentNoiseType
    );
  }

  /**
   * Maps an internal noise profile type key to its localized abbreviated display name,
   * derived from the canonical NOISE_PROFILES constant via NOISE_SHORT_NAMES.
   * @param {string} type - Machine identifier for the noise profile.
   * @returns {string} Localized abbreviated display title for space-constrained UI.
   * @private
   */
  _getDisplayName(type) {
    return _(NOISE_SHORT_NAMES.get(type) ?? DEFAULT_NOISE_SHORT_NAME);
  }

  /**
   * Toggles audio stream playback state between playing and stopped.
   * @returns {void}
   * @private
   */
  _togglePlayback() {
    this._wasPlayingBeforeSleep = false;
    logger.debug(
      this._isLoggingEnabled(),
      `Toggling playback (currently ${this._isPlaying ? 'playing' : 'stopped'}).`
    );
    if (!this._isPlaying) {
      this._startAudioStream();
    } else {
      this._stopAudioStream();
    }
  }

  /**
   * Spawns a GStreamer subprocess via Gio.SubprocessLauncher using a pinned
   * trusted binary path and sanitized environment to generate procedural audio.
   * @returns {void}
   * @private
   */
  _startAudioStream() {
    this._stopAudioStream(false, false);

    if (!this._indicator) return;

    try {
      const gstBinaryPath = this._resolveGstBinary();
      if (!gstBinaryPath) {
        logger.error(
          this._isLoggingEnabled(),
          'Trusted gst-launch-1.0 binary not found.'
        );
        Main.notifyError(
          _('Generative Noise'),
          _(
            'GStreamer tool "gst-launch-1.0" is missing. Please install gstreamer1.0-tools.'
          )
        );
        this._stopAudioStream(true);
        return;
      }

      // Defense-in-depth: re-validate noise type and volume against canonical
      // whitelists and finite bounds immediately before constructing argv
      if (!VALID_NOISE_TYPES.has(this._currentNoiseType)) {
        throw new Error(
          `Noise type "${this._currentNoiseType}" failed whitelist validation.`
        );
      }

      this._currentVolume = sanitizeVolume(this._currentVolume);

      const argv = buildGstArgv(
        gstBinaryPath,
        this._currentNoiseType,
        this._currentVolume
      );

      logger.info(
        this._isLoggingEnabled(),
        `Starting audio stream (profile=${this._currentNoiseType}, volume=${this._currentVolume.toFixed(4)}).`
      );

      const launcher = Gio.SubprocessLauncher.new(
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
      );
      launcher.setenv('PATH', SANITIZED_SUBPROCESS_PATH, true);
      this._subprocess = launcher.spawnv(argv);

      this._isPlaying = true;
      this._syncIndicator();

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

        // Only update UI state if this subprocess is still the active one;
        // a newer stream may have already replaced it during profile switching
        if (this._subprocess === activeSubprocess) {
          this._subprocess = null;
          if (this._waitCancellable === waitCancellable) {
            this._waitCancellable = null;
          }
          const exitDesc = proc.get_if_exited()
            ? `code ${proc.get_exit_status()}`
            : `signal ${proc.get_if_signaled() ? proc.get_term_sig() : 'unknown'}`;
          this._onProcessExited(exitDesc);
        }
      });
    } catch (e) {
      logger.error(this._isLoggingEnabled(), 'Stream execution failed', e);
      Main.notifyError(
        _('Generative Noise'),
        _('Could not initialize procedural audio stream.')
      );
      this._stopAudioStream(true);
    }
  }

  /**
   * Handles asynchronous exit events from the GStreamer subprocess.
   * Resets playback state and synchronizes the panel indicator.
   * @param {string} exitDescription - Human-readable exit code or termination signal summary.
   * @returns {void}
   * @private
   */
  _onProcessExited(exitDescription) {
    if (!this._indicator) return;
    logger.debug(
      this._isLoggingEnabled(),
      `Process exited (${exitDescription}).`
    );
    this._isPlaying = false;
    this._syncIndicator();
  }

  /**
   * Terminates the active GStreamer subprocess safely via direct SIGTERM delivery
   * (or immediate SIGKILL via force_exit when forceImmediate is true).
   * Uses Gio.Subprocess signaling instead of spawning a separate `kill` process,
   * providing reliable signal delivery without transient process overhead.
   * @param {boolean} [forceImmediate=false] - Whether to force-kill via SIGKILL immediately.
   * @param {boolean} [syncUi=true] - Whether to synchronize the indicator UI after stopping.
   * @returns {void}
   * @private
   */
  _stopAudioStream(forceImmediate = false, syncUi = true) {
    if (this._volumeRestartTimeoutId) {
      GLib.Source.remove(this._volumeRestartTimeoutId);
      this._volumeRestartTimeoutId = null;
    }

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
    if (syncUi) {
      this._syncIndicator();
    }
  }

  /**
   * Binds system power state signals (PrepareForSleep) to automatically
   * pause and resume audio playback across sleep/wake cycles.
   * Uses asynchronous D-Bus proxy construction to avoid blocking the
   * GNOME Shell compositor main thread.
   * @returns {void}
   * @private
   */
  _setupPowerManagerListener() {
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

            // Guard: extension may have been disabled or re-enabled during async proxy construction
            if (
              cancellable.is_cancelled() ||
              this._proxyCreationCancellable !== cancellable ||
              !this._settings
            ) {
              return;
            }

            if (this._prepareForSleepId && this._loginProxy) {
              try {
                this._loginProxy.disconnect(this._prepareForSleepId);
              } catch {
                // Suppress errors if prior proxy was already invalidated
              }
              this._prepareForSleepId = null;
              this._loginProxy = null;
            }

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
                if (isSleeping && this._isPlaying) {
                  logger.info(
                    this._isLoggingEnabled(),
                    'System entering sleep; pausing active audio stream.'
                  );
                  this._stopAudioStream();
                  this._wasPlayingBeforeSleep = true;
                } else if (!isSleeping && this._wasPlayingBeforeSleep) {
                  logger.info(
                    this._isLoggingEnabled(),
                    'System resumed from sleep; restarting audio stream.'
                  );
                  this._wasPlayingBeforeSleep = false;
                  this._startAudioStream();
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
   * Extension deactivation routine. Cleans up audio streams, disconnects settings
   * listeners, unbinds D-Bus proxies, and destroys UI elements unconditionally.
   * @returns {void}
   */
  disable() {
    const loggingEnabled = this._isLoggingEnabled();
    logger.info(loggingEnabled, 'Disabling extension.');

    if (this._volumeRestartTimeoutId) {
      GLib.Source.remove(this._volumeRestartTimeoutId);
      this._volumeRestartTimeoutId = null;
    }

    this._stopAudioStream(true, false);

    if (this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }

    if (this._settings && this._settingsChangedId) {
      this._settings.disconnect(this._settingsChangedId);
    }
    this._settingsChangedId = null;
    this._settingsData = null;
    this._settings = null;

    // Cancel any in-flight async D-Bus proxy creation to prevent stale
    // callbacks from firing after re-enable and leaking duplicate handlers
    if (this._proxyCreationCancellable) {
      this._proxyCreationCancellable.cancel();
      this._proxyCreationCancellable = null;
    }

    if (this._prepareForSleepId && this._loginProxy) {
      try {
        this._loginProxy.disconnect(this._prepareForSleepId);
      } catch {
        // Suppress errors during teardown if proxy was already invalidated
      }
    }
    this._prepareForSleepId = null;
    this._loginProxy = null;

    this._gstBinaryPath = null;
    this._customGIcon = null;
    this._currentIconStyle = null;
    this._currentNoiseType = null;
    this._currentNoiseName = null;
    this._currentVolume = null;
    this._wasPlayingBeforeSleep = false;

    logger.debug(loggingEnabled, 'Extension disabled and resources cleared.');
  }
}
