/**
 * @file extension.js
 * @brief GNOME Generative Noise - Quick Settings Integration & Extended Profiles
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
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

/**
 * Mapping table associating user-selectable icon style keys to their corresponding
 * SVG asset filenames stored within the extension bundle.
 * @type {Object.<string, string>}
 */
const ICON_MAP = {
  'medium-sharp': 'generative-noise-medium-sharp-symbolic.svg',
  'medium-wave': 'generative-noise-medium-wave-symbolic.svg',
  'compact-sharp': 'generative-noise-compact-sharp-symbolic.svg',
  'compact-wave': 'generative-noise-compact-wave-symbolic.svg',
  'solid-sharp': 'generative-noise-solid-sharp-symbolic.svg',
  'solid-centered': 'generative-noise-solid-centered-symbolic.svg',
  default: 'generative-noise-symbolic.svg',
};

/**
 * Set of validated icon style keys to safeguard against invalid configuration states.
 * @type {Set<string>}
 */
const VALID_ICON_STYLES = new Set(Object.keys(ICON_MAP));

/**
 * Canonical list of supported algorithmic noise profiles and tone generators.
 * This serves as the single source of truth for both UI menu construction and
 * GSettings input validation (defense-in-depth against invalid profile strings).
 * @type {Array<{name: string, shortName: string, type: string}>}
 */
const NOISE_PROFILES = [
  {
    name: 'White Noise (Bright Hiss)',
    shortName: 'White Noise',
    type: 'white-noise',
  },
  {
    name: 'Pink Noise (Balanced Rain)',
    shortName: 'Pink Noise',
    type: 'pink-noise',
  },
  {
    name: 'Brown Noise (Deep Rumble)',
    shortName: 'Brown Noise',
    type: 'red-noise',
  },
  {
    name: 'Blue Noise (High Hiss)',
    shortName: 'Blue Noise',
    type: 'blue-noise',
  },
  {
    name: 'Gaussian Noise (Pure Static)',
    shortName: 'Gaussian Noise',
    type: 'gaussian-noise',
  },
  {
    name: 'Pure Tone (Sine Wave 440Hz)',
    shortName: 'Pure Tone (Sine)',
    type: 'sine',
  },
  {
    name: 'Retro Buzz (Square Wave)',
    shortName: 'Retro Buzz (Square)',
    type: 'square',
  },
  {
    name: 'Synth Texture (Sawtooth Wave)',
    shortName: 'Synth Texture (Saw)',
    type: 'saw',
  },
  {
    name: 'Soft Tone (Triangle Wave)',
    shortName: 'Soft Tone (Triangle)',
    type: 'triangle',
  },
  {
    name: 'Rhythmic Ticks (Clock/Metronome)',
    shortName: 'Rhythmic Ticks',
    type: 'ticks',
  },
];

/**
 * Whitelist set of valid noise type identifiers, derived from NOISE_PROFILES.
 * Used for strict input validation of GSettings values before process argument construction.
 * @type {Set<string>}
 */
const VALID_NOISE_TYPES = new Set(NOISE_PROFILES.map((p) => p.type));

/**
 * Derived lookup map from noise type identifiers to abbreviated display names
 * for space-constrained UI elements (e.g. Quick Settings toggle title).
 * @type {Map<string, string>}
 */
const NOISE_SHORT_NAMES = new Map(
  NOISE_PROFILES.map((p) => [p.type, p.shortName])
);

/**
 * Trusted root-owned system locations for the GStreamer CLI binary.
 * Checked in order on demand to avoid resolving user-writable $PATH directories.
 * @type {string[]}
 */
const TRUSTED_GST_PATHS = [
  '/usr/bin/gst-launch-1.0',
  '/bin/gst-launch-1.0',
  '/run/current-system/sw/bin/gst-launch-1.0',
  '/usr/local/bin/gst-launch-1.0',
];

/**
 * Sanitized system PATH assigned to the GStreamer subprocess environment.
 * @type {string}
 */
const SANITIZED_SUBPROCESS_PATH = '/usr/bin:/bin:/run/current-system/sw/bin';

/**
 * Expected GLib.VariantType for systemd-logind PrepareForSleep signals.
 * @type {GLib.VariantType}
 */
const PREPARE_FOR_SLEEP_VARIANT_TYPE = new GLib.VariantType('(b)');

/**
 * @class GenerativeNoiseToggle
 * @brief Quick settings menu toggle component representing the noise generator state.
 */
const GenerativeNoiseToggle = GObject.registerClass(
  class GenerativeNoiseToggle extends QuickSettings.QuickMenuToggle {
    /**
     * Initializes the quick menu toggle item, binds click events, and constructs the submenu.
     * @param {GnomeGenerativeNoiseExtension} extension - Reference to the main extension instance.
     */
    _init(extension) {
      super._init({
        title: extension._currentNoiseName,
        gicon: extension._customGIcon,
        toggleMode: true,
        accessibleName: 'GNOME Generative Noise',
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

      // Build the native submenu header with current icon and branding
      this.menu.setHeader(
        extension._customGIcon,
        'Generative Noise',
        'Select Profile'
      );

      // Make the submenu header icon interactive to toggle playback on/off
      this._connectHeaderIcon();

      /**
       * Map of noise type identifiers to their corresponding PopupMenuItem instances.
       * @type {Object.<string, PopupMenu.PopupMenuItem>}
       * @private
       */
      this._menuItems = {};

      /**
       * Map of noise type identifiers to their full descriptive menu label strings.
       * @type {Object.<string, string>}
       * @private
       */
      this._profileLabels = {};

      // Populate submenu options from the canonical profiles constant
      NOISE_PROFILES.forEach((profile) => {
        const menuItem = new PopupMenu.PopupMenuItem(profile.name);
        this._profileLabels[profile.type] = profile.name;

        menuItem.connectObject(
          'activate',
          () => {
            this._extension?._settings?.set_string('noise-type', profile.type);
          },
          this
        );
        this.menu.addMenuItem(menuItem);
        this._menuItems[profile.type] = menuItem;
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
        actor.accessible_name = 'Toggle Generative Noise Playback';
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
        this.menu.setHeader(gicon, 'Generative Noise', 'Select Profile');
        this._connectHeaderIcon();
      }
    }

    /**
     * Updates the toggle button state, active checkmarks, and styling.
     * @param {boolean} isPlaying - Current audio stream execution status.
     * @param {string} noiseName - Human-readable name of the active noise profile.
     * @param {string} noiseType - Machine-readable identifier of the active profile.
     */
    updateState(isPlaying, noiseName, noiseType) {
      this.checked = isPlaying;
      this.title = noiseName;

      // Refresh submenu checkmarks and active styling classes
      for (const [type, item] of Object.entries(this._menuItems)) {
        if (item) {
          const baseName = this._profileLabels[type] || '';
          if (type === noiseType) {
            item.label.text = `✓  ${baseName}`;
            item.add_style_class_name('active-profile');
          } else {
            item.label.text = baseName;
            item.remove_style_class_name('active-profile');
          }
        }
      }
    }

    /**
     * Cleans up signal handlers and extension references upon widget destruction.
     */
    destroy() {
      this._disconnectHeaderIcon();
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
  class GenerativeNoiseIndicator extends QuickSettings.SystemIndicator {
    /**
     * Initializes the status indicator and instantiates the managed QuickToggle.
     * @param {GnomeGenerativeNoiseExtension} extension - Reference to the main extension instance.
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
     * @param {Gio.FileIcon} gicon - The icon reference to apply.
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
     * @param {string} noiseName - Selected noise profile display name.
     * @param {string} noiseType - Selected noise profile key.
     */
    updateIndicatorState(isPlaying, noiseName, noiseType) {
      this.quickToggle.updateState(isPlaying, noiseName, noiseType);
      this._indicator.visible = isPlaying;
    }

    /**
     * Cleans up quick settings items upon destruction.
     */
    destroy() {
      this.quickSettingsItems.forEach((item) => item.destroy());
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
    this._settings = this.getSettings(
      'org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise'
    );

    // Resolve user icon style preference with fallback validation
    const rawIconStyle = this._settings.get_string('icon-style');
    this._currentIconStyle = VALID_ICON_STYLES.has(rawIconStyle)
      ? rawIconStyle
      : 'medium-sharp';

    this._customGIcon = this._resolveIcon(this._currentIconStyle);

    // Initialize state flags and identifiers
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

    // Validate and load noise profile type against the canonical whitelist
    const rawNoiseType = this._settings.get_string('noise-type');
    this._currentNoiseType = VALID_NOISE_TYPES.has(rawNoiseType)
      ? rawNoiseType
      : 'white-noise';

    // Validate and clamp volume multiplier to safe finite bounds [0.0, 1.0]
    const rawVolume = this._settings.get_double('volume');
    this._currentVolume =
      typeof rawVolume === 'number' && Number.isFinite(rawVolume)
        ? Math.max(0.0, Math.min(1.0, rawVolume))
        : 0.7;

    this._currentNoiseName = this._getDisplayName(this._currentNoiseType);

    // Register Quick Settings system indicator defensively
    this._indicator = new GenerativeNoiseIndicator(this);
    if (Main.panel?.statusArea?.quickSettings?.addExternalIndicator) {
      Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
    } else {
      console.warn(
        '[GenerativeNoise] Quick Settings panel is unavailable; indicator not registered.'
      );
    }
    this._syncIndicator();

    // Listen for GSettings configuration updates
    this._settingsChangedId = this._settings.connect(
      'changed',
      (settings, key) => {
        if (key === 'noise-type') {
          const newType = settings.get_string('noise-type');
          if (VALID_NOISE_TYPES.has(newType)) {
            this._currentNoiseType = newType;
            this._currentNoiseName = this._getDisplayName(
              this._currentNoiseType
            );
            if (this._isPlaying) {
              this._startAudioStream();
            } else {
              this._syncIndicator();
            }
          }
        } else if (key === 'volume') {
          const newVol = settings.get_double('volume');
          if (typeof newVol === 'number' && Number.isFinite(newVol)) {
            this._currentVolume = Math.max(0.0, Math.min(1.0, newVol));
            if (this._isPlaying) {
              if (this._volumeRestartTimeoutId) {
                GLib.Source.remove(this._volumeRestartTimeoutId);
              }
              this._volumeRestartTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                120,
                () => {
                  this._volumeRestartTimeoutId = null;
                  if (this._isPlaying) {
                    this._startAudioStream();
                  }
                  return GLib.SOURCE_REMOVE;
                }
              );
            }
          }
        } else if (key === 'icon-style') {
          const newStyle = settings.get_string('icon-style');
          if (VALID_ICON_STYLES.has(newStyle)) {
            this._currentIconStyle = newStyle;
            this._customGIcon = this._resolveIcon(newStyle);
            if (this._indicator) {
              this._indicator.updateIcon(this._customGIcon);
            }
          }
        }
      }
    );

    // Setup system sleep/resume lifecycle hooks via logind D-Bus proxy
    this._setupPowerManagerListener();
  }

  /**
   * Resolves a Gio.FileIcon reference from an icon style key without synchronous I/O.
   * @param {string} styleKey - The configuration key for the icon style.
   * @returns {Gio.Icon} The resolved icon instance.
   * @private
   */
  _resolveIcon(styleKey) {
    const filename = VALID_ICON_STYLES.has(styleKey)
      ? ICON_MAP[styleKey]
      : ICON_MAP['medium-sharp'];
    const iconFile = this.dir.resolve_relative_path(
      `icons/scalable/status/${filename}`
    );

    return iconFile
      ? new Gio.FileIcon({ file: iconFile })
      : Gio.icon_new_for_string('audio-volume-high-symbolic');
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
   * Maps an internal noise profile type key to its abbreviated display name,
   * derived from the canonical NOISE_PROFILES constant via NOISE_SHORT_NAMES.
   * @param {string} type - Machine identifier for the noise profile.
   * @returns {string} Abbreviated display title for space-constrained UI.
   * @private
   */
  _getDisplayName(type) {
    return NOISE_SHORT_NAMES.get(type) ?? 'White Noise';
  }

  /**
   * Toggles audio stream playback state between playing and stopped.
   * @returns {void}
   * @private
   */
  _togglePlayback() {
    this._wasPlayingBeforeSleep = false;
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
        console.error(
          '[GenerativeNoise] Trusted gst-launch-1.0 binary not found.'
        );
        Main.notifyError(
          'Generative Noise',
          'GStreamer tool "gst-launch-1.0" is missing. Please install gstreamer1.0-tools.'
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

      this._currentVolume = Number.isFinite(this._currentVolume)
        ? Math.max(0.0, Math.min(1.0, this._currentVolume))
        : 0.7;

      // Construct GStreamer pipeline as array-based argv (per AGENTS.md §2).
      // Property assignments use gst-launch key=value syntax within single
      // argv elements; values are pre-validated against whitelists and bounds.
      // Volume uses toFixed(4) to prevent floating-point precision artifacts
      // (e.g. 0.30000000000000004) from reaching the GStreamer property parser.
      const argv = [
        gstBinaryPath,
        'audiotestsrc',
        `wave=${this._currentNoiseType}`,
        '!',
        'volume',
        `volume=${this._currentVolume.toFixed(4)}`,
        '!',
        'autoaudiosink',
      ];

      const launcher = Gio.SubprocessLauncher.new(
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
      );
      launcher.setenv('PATH', SANITIZED_SUBPROCESS_PATH, true);
      this._subprocess = launcher.spawnv(argv);

      this._isPlaying = true;
      this._syncIndicator();

      // Monitor subprocess lifecycle asynchronously. Gio.Subprocess handles
      // child reaping automatically, preventing the zombie process leaks
      // inherent to the GLib.spawn_async + DO_NOT_REAP_CHILD pattern.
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
      console.error(`[GenerativeNoise] Stream execution failed: ${e.message}`);
      Main.notifyError(
        'Generative Noise',
        'Could not initialize procedural audio stream.'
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
    console.debug(`[GenerativeNoise] Process exited (${exitDescription})`);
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
      try {
        if (forceImmediate) {
          procToStop.force_exit();
        } else {
          procToStop.send_signal(15); // SIGTERM
        }
      } catch (e) {
        // Process may have already exited naturally before signal delivery
        console.debug(`[GenerativeNoise] Signal delivery note: ${e.message}`);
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
            this._prepareForSleepId = this._loginProxy.connect(
              'g-signal',
              (_proxy, _senderName, signalName, parameters) => {
                if (
                  signalName === 'PrepareForSleep' &&
                  parameters?.is_of_type(PREPARE_FOR_SLEEP_VARIANT_TYPE)
                ) {
                  const [isSleeping] = parameters.deepUnpack();
                  if (isSleeping && this._isPlaying) {
                    this._stopAudioStream();
                    this._wasPlayingBeforeSleep = true;
                  } else if (!isSleeping && this._wasPlayingBeforeSleep) {
                    this._wasPlayingBeforeSleep = false;
                    this._startAudioStream();
                  }
                }
              }
            );
          } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
              return;
            }
            console.warn(
              `[GenerativeNoise] Could not bind to login1 power manager: ${e.message}`
            );
          }
        }
      );
    } catch (e) {
      console.warn(
        `[GenerativeNoise] Could not initiate login1 proxy creation: ${e.message}`
      );
    }
  }

  /**
   * Extension deactivation routine. Cleans up audio streams, disconnects settings
   * listeners, unbinds D-Bus proxies, and destroys UI elements.
   * @returns {void}
   */
  disable() {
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
      this._settingsChangedId = null;
    }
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
      this._prepareForSleepId = null;
    }
    this._loginProxy = null;

    this._gstBinaryPath = null;
    this._customGIcon = null;
    this._wasPlayingBeforeSleep = false;
  }
}
