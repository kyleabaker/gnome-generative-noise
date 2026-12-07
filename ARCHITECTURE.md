# Architecture Overview: GNOME Generative Noise

This document outlines the architectural design, system interactions, process lifecycle management, and core subsystems of the **Generative Noise** GNOME Shell extension.

---

## 1. System Architecture & Core Philosophy

The extension is engineered around three core principles:

1. **Zero-Asset Procedural Synthesis:** No pre-recorded audio files (.mp3, .ogg) are stored on disk. All acoustic output is computed dynamically in real time via mathematical oscillators.
2. **Process Isolation & Security:** Audio generation runs in an isolated, non-privileged background process supervised via `Gio.SubprocessLauncher` and `Gio.Subprocess`, preventing blocking operations on the GNOME Shell main event loop and pinning trusted system binary paths.
3. **Strict Memory & Signal Hygiene:** Every GSettings signal, D-Bus proxy watcher, async `Gio.Cancellable`, timer source, and child process handle is explicitly registered and cleaned up during extension teardown (`disable()`), ensuring zero memory leaks or orphaned processes.

---

## 2. File Component Breakdown

The extension repository structure is organized as follows:

```text
gnome-generative-noise@kyleabaker.github.com/
├── metadata.json                                          # Extension manifest & GNOME version targets
├── extension.js                                           # Thin runtime coordinator for lifecycle, settings, notifications & debounce
├── prefs.js                                               # Libadwaita preferences configuration window
├── stylesheet.css                                         # HIG-compliant namespaced styling for Quick Settings menu items
├── src/
│   ├── audio/
│   │   └── streamManager.js                               # Supervised GStreamer subprocess lifecycle manager (AudioStreamManager)
│   ├── core/
│   │   └── config.js                                      # Shared Shell/GTK-independent catalogs, sanitizers, argv & GVariant helpers
│   ├── settings/
│   │   └── data.js                                        # Validated GSettings key constants, defaults, ranges, and accessor factory
│   ├── system/
│   │   └── powerMonitor.js                                # Async systemd-logind PrepareForSleep D-Bus listener (PowerMonitor)
│   ├── ui/
│   │   └── indicator.js                                   # Quick Settings toggle & top-panel status indicator (runtime-only)
│   └── utils/
│       └── logger.js                                      # Gated, control-character-sanitized console logger ([GnomeGenerativeNoise])
├── icons/                                                 # Scalable SVG icon assets for multiple status icon styles
├── schemas/
│   └── org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml # Constrained GSettings schema
└── tests/
    └── fuzz-config.js                                     # Standalone GJS property & boundary fuzzing harness (dev/CI only)
```

---

## 3. Subsystem Architecture

### A. Shared Core Configuration (`src/core/config.js`)

To adhere to DRY principles and preserve strict process isolation between `extension.js` (GNOME Shell compositor) and `prefs.js` (GTK4/Libadwaita subprocess), all shared data catalogs and pure validation logic reside in `src/core/config.js` with zero Shell or GTK imports:

- Canonical `NOISE_PROFILES` and `ICON_OPTIONS` tables (untranslated keys/labels localized at runtime via `gettext`).
- Prototype-safe `Map` and `Set` lookups (`ICON_MAP`, `VALID_ICON_STYLES`, `VALID_NOISE_TYPES`, `NOISE_SHORT_NAMES`).
- Pure sanitization and builder helpers (`sanitizeNoiseType`, `sanitizeIconStyle`, `sanitizeVolume`, `resolveIconFilename`, `resolveIconGIcon`, `buildGstArgv`, `parsePrepareForSleepVariant`), continuously verified in CI by `gjs -m tests/fuzz-config.js`.

### B. Settings Accessors & Diagnostics (`src/settings/data.js`, `src/utils/logger.js`)

- **Settings Data Layer (`src/settings/data.js`):** Derives `NOISE_TYPE_OPTIONS`, `ICON_STYLE_OPTIONS`, `DEFAULT_SETTINGS`, `SETTING_RANGES`, `SETTING_KEYS`, and `ENABLE_LOGGING_KEY` directly from `src/core/config.js` to avoid duplication. `createSettingsData(settings)` provides defensive `.get()` / `.set()` accessors for `NOISE_TYPE`, `ICON_STYLE`, `VOLUME`, and `ENABLE_LOGGING` shared by `extension.js` and `prefs.js`, with whitelist checks, finite numeric clamping (normalizing `-0` to `+0`), boolean coercion, and null-safe defaults.
- **Conditional Journal Logger (`src/utils/logger.js`):** Exports `logger` (`log`, `debug`, `info`, `warn`, `error`) gated by the `enable-logging` boolean GSettings key (disabled by default). Prefixes output with `[GnomeGenerativeNoise]`, strips ASCII/C1 control characters (including CR, LF, NUL, and ESC), and caps payloads at 256 characters to prevent journal/terminal escape injection.
- **Preferences Diagnostics Group (`prefs.js`):** Adds a bottom **Diagnostics** `Adw.PreferencesGroup` exposing an `Adw.SwitchRow` bound to `enable-logging` and a destructive **Reset to Defaults** button (`Adw.ActionRow` suffix) that resets all audio, appearance, and logging keys to their schema defaults.

### C. Procedural Audio Engine (GStreamer Pipeline)

Instead of looping static buffers, the extension invokes GStreamer's mathematical sound source generator (`audiotestsrc`) piped directly into local audio hardware (`autoaudiosink`).

- **Pipeline Structure:**

```bash
/usr/bin/gst-launch-1.0 audiotestsrc wave=<profile> ! volume volume=<level> ! autoaudiosink
```

- **Supported Profiles (Mapped via GStreamer Wave types):**
  - `white-noise` -> Equal energy per frequency (Bright hiss)
  - `pink-noise` -> Equal energy per octave (Balanced rain)
  - `red-noise` -> Brownian motion drop-off (Deep rumble)
  - `blue-noise` -> High-frequency boosted hiss
  - `gaussian-noise` -> Pure statistical static
  - `sine` -> Clean fundamental tone (440Hz)
  - `square` -> Sharp square wave buzz
  - `saw` -> Rich harmonic sawtooth sweep
  - `triangle` -> Mellow rounded triangle tone
  - `ticks` -> Steady rhythmic pulse

All profile type identifiers and volume multipliers are constrained at the GSettings XML schema layer (`<choices>` / `<range>`) and re-validated in JavaScript via `src/core/config.js` before being passed into the process argument vector.

### D. Quick Settings Integration (`src/ui/indicator.js`)

The extension integrates natively into the GNOME Shell Quick Settings panel via a runtime-only UI module (never imported by `prefs.js`) containing two GObject-registered classes wired to `extension.js` through explicit callbacks (`onToggle`, `onSelectProfile`, `isLoggingEnabled`, `gettext`):

- **`GenerativeNoiseIndicator` (SystemIndicator):** Manages the top panel status tray icon (visible only during active playback) and instantiates the toggle widget. Registered defensively via `Main.panel?.statusArea?.quickSettings?.addExternalIndicator()`.
- **`GenerativeNoiseToggle` (QuickMenuToggle):** A toggle button with an attached dropdown submenu. Clicking the toggle starts or stops playback. The submenu lists all available profiles using native `PopupMenu.Ornament.CHECK` indicators and the namespaced `.generative-noise-active-profile` CSS class. The submenu header icon also toggles playback on primary pointer click or touch end.
- **Customizable Icons:** Users can select from multiple SVG icon styles (`medium-sharp`, `medium-wave`, `compact-sharp`, `compact-wave`, `solid-sharp`, `solid-centered`, or `default`) via GSettings. Icons are resolved lazily as `Gio.FileIcon` handles (without synchronous main-thread `query_exists()` calls) with fallback to `'audio-volume-high-symbolic'`.

### E. Process Supervision & Watchdogs (`src/audio/streamManager.js`)

Encapsulated in the Shell- and GTK-independent `AudioStreamManager` class, background processes are managed robustly (reporting categorized startup failures back to `extension.js` for localized `Main.notifyError` display):

- **Secure Spawning:** Resolves `gst-launch-1.0` on demand against trusted root-owned system paths (`TRUSTED_GST_PATHS`) and spawns via `Gio.SubprocessLauncher` with `STDOUT_SILENCE | STDERR_SILENCE`, a sanitized `PATH`, and an explicit array-based `argv`. Volume updates while playing are debounced (`120ms`) via a tracked `GLib.timeout_add` source to prevent fork storms.
- **Automatic Child Reaping & Safe Exit Decoding:** `Gio.Subprocess.wait_async()` monitors the spawned process with a dedicated `Gio.Cancellable`. Exit descriptions guard `proc.get_if_exited()` before calling `proc.get_exit_status()` to avoid `WIFEXITED` critical assertions on signal-terminated children.
- **Stale Callback Guard:** When switching profiles during active playback, a new subprocess replaces the previous one. An identity comparison (`this._subprocess === activeSubprocess`) ensures that only the callback for the currently active subprocess updates UI state — stale callbacks from replaced subprocesses are silently discarded.
- **Direct Signal Delivery:** Process termination uses `Gio.Subprocess.send_signal(15)` (`SIGTERM`) during normal stops and `Gio.Subprocess.force_exit()` (`SIGKILL`) during extension disable or post-spawn error recovery.

### F. Suspend & Resume Intelligence (`src/system/powerMonitor.js`)

Encapsulated in the Shell- and GTK-independent `PowerMonitor` class, the extension binds to system sleep/resume notifications via the system D-Bus `org.freedesktop.login1` manager:

- The D-Bus proxy is constructed asynchronously (`Gio.DBusProxy.new_for_bus()`) with `DO_NOT_LOAD_PROPERTIES | DO_NOT_AUTO_START` and a per-invocation `Gio.Cancellable` verified upon completion to prevent stale callback races across rapid `disable()`/`enable()` cycles.
- Incoming `PrepareForSleep` signal parameters are strictly validated against `GLib.VariantType('(b)')` via `parsePrepareForSleepVariant()` before unpacking.
- When `PrepareForSleep` emits `true` (sleeping) while audio is playing, the extension terminates the active GStreamer stream and flags `_wasPlayingBeforeSleep = true`.
- Upon waking (`false`), if the flag is set, the extension automatically restarts the procedural stream at the previous volume and noise profile.
