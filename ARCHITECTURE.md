# Architecture Overview: GNOME Generative Noise

This document outlines the architectural design, runtime boundaries, process lifecycle management, module dependencies, verification suite, and packaging pipeline of the **Generative Noise** GNOME Shell extension.

---

## 1. System Architecture & Core Philosophy

### Extension Identity

| Property                        | Value                                                                       |
| :------------------------------ | :-------------------------------------------------------------------------- |
| **UUID**                        | `gnome-generative-noise@kyleabaker.github.com`                              |
| **Display Name**                | `Generative Noise`                                                          |
| **Version (`version-name`)**    | `1.0.0`                                                                     |
| **Target GNOME Shell Versions** | `45`, `46`, `47`, `48`, `49`, `50`, `51`                                    |
| **Session Modes**               | Default (`["user"]`; `"session-modes"` intentionally omitted)               |
| **GSettings Schema ID**         | `org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise`   |
| **GSettings Path**              | `/org/gnome/shell/extensions/com/github/kyleabaker/gnome-generative-noise/` |
| **Gettext Domain**              | `gnome-generative-noise`                                                    |

### Core Principles

1. **Zero-Asset Procedural Synthesis:** No pre-recorded audio files (`.mp3`, `.ogg`) are stored on disk. All acoustic output is computed dynamically in real time via GStreamer mathematical oscillators (`audiotestsrc`).
2. **Process Isolation & Explicit Boundaries:** `extension.js` runs directly inside the `gnome-shell` compositor process (Wayland and X11), `prefs.js` executes in a separate GTK4/Libadwaita preferences subprocess, and audio synthesis runs in an isolated `gst-launch-1.0` child process supervised via `Gio.SubprocessLauncher` and `Gio.Subprocess` using pinned trusted binary paths.
3. **Strict Memory & Signal Hygiene:** Every GSettings listener, D-Bus proxy watcher, async `Gio.Cancellable`, timer source, UI widget, and child process handle is explicitly tracked and released unconditionally during extension teardown (`disable()`) or preferences window close.

### High-Level Component & Boundary Diagram

```mermaid
flowchart LR
  subgraph Shell["gnome-shell Compositor Process"]
    Ext["extension.js (Coordinator)"]
    UI["src/ui/indicator.js (Quick Settings UI)"]
    Stream["src/audio/streamManager.js (AudioStreamManager)"]
    Power["src/system/powerMonitor.js (PowerMonitor)"]
  end

  subgraph Prefs["GTK4 / Libadwaita Subprocess"]
    PrefsWin["prefs.js (ExtensionPreferences)"]
  end

  subgraph Shared["Pure JS / GIO Modules"]
    Config["src/core/config.js"]
    Data["src/settings/data.js"]
    Log["src/utils/logger.js"]
  end

  subgraph System["Session & System Interfaces"]
    Dconf[("dconf / GSettings")]
    Logind["systemd-logind (System D-Bus)"]
    Gst["gst-launch-1.0 Subprocess"]
    Audio["PipeWire / PulseAudio"]
    Icons["icons/scalable/status/*.svg"]
  end

  Ext --> UI
  Ext --> Stream
  Ext --> Power
  Ext --> Data
  Ext --> Config
  Ext --> Log

  UI --> Config
  UI --> Log
  Stream --> Config
  Stream --> Log
  Power --> Config
  Power --> Log
  Data --> Config

  PrefsWin --> Data
  PrefsWin --> Config
  PrefsWin --> Log

  Dconf <-->|"changed / get / set"| Ext
  Dconf <-->|"bind / changed / set"| PrefsWin
  Logind -->|"PrepareForSleep (b)"| Power
  Stream -->|"spawnv / SIGTERM / SIGKILL"| Gst
  Gst -->|"autoaudiosink"| Audio
  Icons -.->|"Lazy Gio.FileIcon"| Config
```

---

## 2. File Component Breakdown

```text
gnome-generative-noise@kyleabaker.github.com/
├── metadata.json                                          # Extension manifest, schema ID, gettext domain & Shell targets
├── extension.js                                           # Thin runtime coordinator for lifecycle, settings, notifications & debounce
├── prefs.js                                               # Libadwaita preferences configuration window
├── stylesheet.css                                         # Namespaced Quick Settings popup menu styling
├── src/
│   ├── audio/
│   │   └── streamManager.js                               # Supervised GStreamer subprocess lifecycle manager (AudioStreamManager)
│   ├── core/
│   │   └── config.js                                      # Shared Shell/GTK-independent catalogs, sanitizers, argv & GVariant helpers
│   ├── settings/
│   │   └── data.js                                        # Validated GSettings key constants, defaults, ranges & accessor factory
│   ├── system/
│   │   └── powerMonitor.js                                # Async systemd-logind PrepareForSleep D-Bus listener (PowerMonitor)
│   ├── ui/
│   │   └── indicator.js                                   # Quick Settings toggle & top-panel status indicator (runtime-only)
│   └── utils/
│       └── logger.js                                      # Gated, control-character-sanitized console logger ([GnomeGenerativeNoise])
├── icons/
│   └── scalable/
│       └── status/                                        # 7 bundled symbolic SVG status icon assets
├── schemas/
│   └── org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml # Constrained GSettings schema
├── tests/
│   └── fuzz-config.js                                     # Standalone GJS property & boundary test harness (dev/CI only)
├── tools/
│   ├── Makefile                                           # Lint, test, schema compile, gnome-extensions pack & install targets
│   ├── setup-dev-symlink                                  # Atomic local extension symlink helper for development
│   └── update                                             # Minor/patch dependency update & verification script
└── .github/
    └── workflows/
        ├── ci.yaml                                        # Read-only CI verification & artifact upload workflow
        └── release.yaml                                   # Tag-triggered (v*) package build & GitHub Release workflow
```

---

## 3. Process Isolation & Module Boundaries

GNOME Shell 45+ separates the compositor runtime from the preferences UI into distinct processes with incompatible widget toolkits. The codebase enforces a three-layer ESM import boundary:

| Layer                           | Modules                                                                                                                         | Execution Context                          | Allowed Platform Imports                                                                                            | Excluded Imports                                                                        |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------- |
| **Runtime Shell & UI**          | `extension.js`, `src/ui/indicator.js`                                                                                           | `gnome-shell` compositor main loop         | `gi://GLib`, `gi://GObject`, `gi://Clutter`, `resource:///org/gnome/shell/...`                                      | `gi://Gtk`, `gi://Adw`, `gi://Gdk`, `...extensions/prefs.js`                            |
| **Preferences UI**              | `prefs.js`                                                                                                                      | Separate GTK4 / Libadwaita subprocess      | `gi://Adw`, `gi://Gio`, `gi://Gtk`, `gi://GObject`, `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js` | `gi://Clutter`, `gi://St`, `gi://Meta`, `gi://Shell`, `resource:///org/gnome/shell/...` |
| **Shared Pure Core & Services** | `src/core/config.js`, `src/audio/streamManager.js`, `src/settings/data.js`, `src/system/powerMonitor.js`, `src/utils/logger.js` | Runtime, preferences, or headless `gjs -m` | `gi://GLib`, `gi://Gio`, pure JavaScript                                                                            | All Shell UI and GTK/Libadwaita modules                                                 |

- Both entry points (`GnomeGenerativeNoiseExtension` extending `Extension`, and `GenerativeNoisePreferences` extending `ExtensionPreferences`) allocate zero runtime state at module evaluation or construction time.
- Every `GObject.registerClass()` definition declares an explicit, extension-scoped `GTypeName`:
  - `GenerativeNoiseToggle` (`src/ui/indicator.js`)
  - `GenerativeNoiseIndicator` (`src/ui/indicator.js`)
  - `GenerativeNoiseChoiceOptionItem` (`prefs.js`)

---

## 4. System Boundaries & External Interfaces

Four architectural boundaries cross into or out of the `gnome-shell` process:

1. **Dconf / `GSettings` Shared Session Configuration (`prefs.js` / session clients ↔ `extension.js`):** Bidirectional configuration store backed by schema `org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise`. Both `extension.js` and `prefs.js` invoke `this.getSettings()` with no arguments so the schema identifier resolves directly from `metadata.json`.
2. **System D-Bus Power Management (`org.freedesktop.login1` → `src/system/powerMonitor.js`):** Subscribes on `Gio.BusType.SYSTEM` to `org.freedesktop.login1` (`/org/freedesktop/login1`, interface `org.freedesktop.login1.Manager`) for the `PrepareForSleep` signal emitted by `systemd-logind`.
3. **Child Subprocess Execution (`src/audio/streamManager.js` → `gst-launch-1.0` → PipeWire/PulseAudio):** Spawns the GStreamer CLI binary directly via `Gio.SubprocessLauncher.spawnv()` (without shell string evaluation) using a pinned absolute binary path, sanitized `PATH`, and silenced `stdout`/`stderr`.
4. **Filesystem Assets & Packaging (`icons/`, `schemas/`, `tools/`, `.github/workflows/`):** Bundled symbolic SVGs under `icons/scalable/status/` are resolved lazily as `Gio.FileIcon` instances; compiled schemas and runtime files are packaged into a `.shell-extension.zip` archive via `gnome-extensions pack`.

### External Interfaces & Configuration Summary

| Interface / Surface                             | Modules & Schema                                                                                    | Type / Mechanism & Default                                                                                                                 | Constraints & Handling                                                                                                                                                  |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`GSettings`: `noise-type`**                   | `schemas/...gschema.xml`, `src/core/config.js`, `src/settings/data.js`, `extension.js`, `prefs.js`  | String (`type="s"`), default `'white-noise'`                                                                                               | XML `<choices>` (10 profiles); `VALID_NOISE_TYPES` `Set` and `sanitizeNoiseType()`; bidirectional sync in `prefs.js`                                                    |
| **`GSettings`: `icon-style`**                   | `schemas/...gschema.xml`, `src/core/config.js`, `src/settings/data.js`, `extension.js`, `prefs.js`  | String (`type="s"`), default `'medium-sharp'`                                                                                              | XML `<choices>` (7 styles); `VALID_ICON_STYLES` `Set`, `ICON_MAP` `Map`, and `sanitizeIconStyle()`; bidirectional sync in `prefs.js`                                    |
| **`GSettings`: `volume`**                       | `schemas/...gschema.xml`, `src/core/config.js`, `src/settings/data.js`, `extension.js`, `prefs.js`  | Double (`type="d"`), default `0.7`                                                                                                         | XML `<range min="0.0" max="1.0" />`; `Number.isFinite()` clamp (`-0.0` normalized to `+0.0`); formatted via `toFixed(4)`; `120ms` restart debounce                      |
| **`GSettings`: `enable-logging`**               | `schemas/...gschema.xml`, `src/settings/data.js`, `src/utils/logger.js`, `extension.js`, `prefs.js` | Boolean (`type="b"`), default `false`                                                                                                      | Boolean coercion in `createSettingsData()`; gates `[GnomeGenerativeNoise]` journal output                                                                               |
| **System D-Bus Signal**                         | `src/system/powerMonitor.js`, `src/core/config.js`                                                  | `org.freedesktop.login1.Manager` `PrepareForSleep`                                                                                         | Async proxy with `DO_NOT_LOAD_PROPERTIES \| DO_NOT_AUTO_START`; validated against `GLib.VariantType('(b)')` via `parsePrepareForSleepVariant()`                         |
| **Audio Subprocess**                            | `src/audio/streamManager.js`, `src/core/config.js`                                                  | `Gio.SubprocessLauncher.spawnv()`, `wait_async()`, `send_signal(15)`, `force_exit()`                                                       | Pinned lookup in `TRUSTED_GST_PATHS`; sanitized `PATH`; `STDOUT_SILENCE \| STDERR_SILENCE`; explicit 8-element `argv`; `get_if_exited()` / `get_if_signaled()` decoding |
| **Bundled SVG Assets**                          | `icons/scalable/status/*.svg`, `src/core/config.js`                                                 | `extensionDir.resolve_relative_path()` → `Gio.FileIcon`                                                                                    | 7 bundled symbolic SVG assets; prototype-safe `ICON_MAP.get()` lookup; `'audio-volume-high-symbolic'` `Gio.ThemedIcon` fallback                                         |
| **Network, Clipboard, Windows, Exported D-Bus** | _Absent_                                                                                            | None (`Soup`, `St.Clipboard`, `Meta.Window`, `Gio.DBusExportedObject`, `eval`, `Function`, dynamic `import()`, keybindings, file monitors) | 100% offline; zero Shell prototype monkey-patching                                                                                                                      |

---

## 5. Session Mode Lifecycle & Main-Thread Execution

### Session Mode Behavior (`["user"]` Default)

Because `metadata.json` omits `"session-modes"`, GNOME Shell applies the default `["user"]` session mode:

- On **screen lock** (`'user'` → `'unlock-dialog'`), GNOME Shell automatically calls `disable()`. The extension stops any active `gst-launch-1.0` subprocess, cancels pending timers and async operations, disconnects GSettings and D-Bus listeners, clears `_wasPlayingBeforeSleep`, and destroys the Quick Settings indicator so no controls remain active on the lock screen.
- On **screen unlock** (`'unlock-dialog'` → `'user'`), GNOME Shell calls `enable()` to rebuild state cleanly from persisted GSettings.
- Because `disable()` resets `_wasPlayingBeforeSleep` during lock-screen transitions, automatic suspend/resume playback restoration applies to unlocked suspend/resume cycles.

### Playback & Power State Transitions

```mermaid
stateDiagram-v2
  [*] --> Disabled
  Disabled --> Stopped: enable()
  Stopped --> Playing: Toggle on
  Playing --> Stopped: Toggle off or subprocess exit
  Playing --> Playing: Profile change (restart stream)
  Playing --> DebouncingRestart: Volume change
  DebouncingRestart --> DebouncingRestart: Volume change (reset 120ms timer)
  DebouncingRestart --> Playing: 120ms timer fires or profile change (restart stream)
  DebouncingRestart --> Stopped: Toggle off
  DebouncingRestart --> PausedForSleep: PrepareForSleep(true) (cancel timer)
  Playing --> PausedForSleep: PrepareForSleep(true)
  PausedForSleep --> Playing: PrepareForSleep(false)
  PausedForSleep --> Playing: Manual toggle (clears resume flag)
  Stopped --> Disabled: disable() / screen lock
  Playing --> Disabled: disable() / screen lock (SIGKILL)
  DebouncingRestart --> Disabled: disable() / screen lock (cancel timer + SIGKILL)
  PausedForSleep --> Disabled: disable() / screen lock (clear resume flag)
```

### Main-Thread Execution Characteristics

All runtime code inside `extension.js` and `src/ui/indicator.js` shares the Mutter compositor main loop. Each subsystem preserves main-thread responsiveness as follows:

| Operation                             | Location                                           | Execution Strategy                                                                                                                                                                      |
| :------------------------------------ | :------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Extension Activation (`enable()`)** | `extension.js`                                     | Loads GSettings values in memory with zero synchronous `$PATH` scans, zero filesystem `stat()` calls, and no startup notification banners.                                              |
| **Icon Resolution**                   | `src/core/config.js` (`resolveIconGIcon`)          | Constructs `Gio.FileIcon` directly without calling `query_exists(null)`; St/GTK texture caches read SVG bytes lazily on render.                                                         |
| **Power Manager Binding**             | `src/system/powerMonitor.js` (`start`)             | Connects asynchronously via `Gio.DBusProxy.new_for_bus()` with `DO_NOT_LOAD_PROPERTIES \| DO_NOT_AUTO_START` to avoid fetching unused properties or subscribing to `PropertiesChanged`. |
| **Binary Lookup**                     | `src/audio/streamManager.js` (`_resolveGstBinary`) | Runs on demand when playback is requested and caches the first executable path found in `TRUSTED_GST_PATHS` for the active enable cycle.                                                |
| **Volume Adjustment**                 | `extension.js` (`_scheduleVolumeRestart`)          | Coalesces continuous slider updates using a tracked `120ms` (`VOLUME_RESTART_DEBOUNCE_MS`) `GLib.timeout_add` source before restarting the GStreamer stream.                            |
| **Subprocess Monitoring**             | `src/audio/streamManager.js` (`start`)             | Reaps child exits asynchronously via `Gio.Subprocess.wait_async()` guarded by a dedicated `Gio.Cancellable`.                                                                            |

---

## 6. Subsystem Architecture

### A. Shared Core Configuration (`src/core/config.js`)

To maintain a single source of truth and preserve strict process isolation between `extension.js` and `prefs.js`, all shared catalogs, constants, and pure validation logic live in `src/core/config.js` with zero Shell or GTK imports:

- **Frozen Constants:** `DEFAULT_NOISE_TYPE` (`'white-noise'`), `DEFAULT_NOISE_SHORT_NAME` (`'White Noise'`), `DEFAULT_ICON_STYLE` (`'medium-sharp'`), `DEFAULT_VOLUME` (`0.7`), `MIN_VOLUME` (`0.0`), `MAX_VOLUME` (`1.0`), `VOLUME_RESTART_DEBOUNCE_MS` (`120`), `SIGTERM` (`15`), `FALLBACK_ICON_NAME` (`'audio-volume-high-symbolic'`), `MENU_HEADER_TITLE` (`'Generative Noise'`), `MENU_HEADER_SUBTITLE` (`'Select Profile'`), `TRUSTED_GST_PATHS`, `SANITIZED_SUBPROCESS_PATH`, and `PREPARE_FOR_SLEEP_VARIANT_TYPE` (`(b)`).
- **Canonical Catalogs:** Deeply frozen `NOISE_PROFILES` and `ICON_OPTIONS` tables holding untranslated labels localized at runtime via `gettext`.
- **Prototype-Safe Collections:** `ICON_MAP` (`Map`), `NOISE_SHORT_NAMES` (`Map`), `VALID_ICON_STYLES` (`Set`), and `VALID_NOISE_TYPES` (`Set`).
- **Pure Helpers:** `sanitizeNoiseType()`, `sanitizeIconStyle()`, `sanitizeVolume()`, `resolveIconFilename()`, `resolveIconGIcon()`, `buildGstArgv()`, and `parsePrepareForSleepVariant()`.

### B. Settings Accessors & Diagnostics (`src/settings/data.js`, `src/utils/logger.js`)

- **Settings Data Layer (`src/settings/data.js`):** Derives `NOISE_TYPE_OPTIONS`, `ICON_STYLE_OPTIONS`, `DEFAULT_SETTINGS`, `SETTING_RANGES`, `SETTING_KEYS`, and `ENABLE_LOGGING_KEY` directly from `src/core/config.js`. `createSettingsData(settings)` returns defensive `.get()` / `.set()` accessors for `NOISE_TYPE`, `ICON_STYLE`, `VOLUME`, and `ENABLE_LOGGING` shared by `extension.js` and `prefs.js`, with whitelist checks, blank/non-numeric rejection, finite clamping (normalizing `-0.0` to `+0.0`), boolean coercion, and null-safe defaults when a backend object is absent.
- **Conditional Journal Logger (`src/utils/logger.js`):** Exports `logger` (`log`, `debug`, `info`, `warn`, `error`) gated by `enable-logging` (disabled by default). Prefixes entries with `[GnomeGenerativeNoise]`, replaces ASCII and C1 control characters (`[\u0000-\u001f\u007f-\u009f]`, including CR, LF, NUL, and ESC) with spaces, and caps sanitized payloads to 256 characters. `logger.error` sanitizes both message and optional exception independently.

### C. Procedural Audio Engine (GStreamer Pipeline)

Instead of looping static buffers, the extension invokes GStreamer's mathematical sound source generator (`audiotestsrc`) chained through `volume` directly into the system audio sink (`autoaudiosink`):

```bash
/usr/bin/gst-launch-1.0 audiotestsrc wave=<profile> ! volume volume=<level> ! autoaudiosink
```

#### Runtime GStreamer Component Mapping

| Pipeline Element / Binary | GStreamer Package Role                        | Example Debian/Ubuntu Package |
| :------------------------ | :-------------------------------------------- | :---------------------------- |
| `gst-launch-1.0`          | CLI pipeline runner                           | `gstreamer1.0-tools`          |
| `audiotestsrc`, `volume`  | Base oscillator & gain elements               | `gstreamer1.0-plugins-base`   |
| `autoaudiosink`           | Automatic PipeWire / PulseAudio sink selector | `gstreamer1.0-plugins-good`   |

#### Supported Noise & Tone Profiles

| Profile Key (`type`) | Short Label (`shortName`) | Full Menu / Prefs Label (`name`) | Acoustic Characteristic           |
| :------------------- | :------------------------ | :------------------------------- | :-------------------------------- |
| `white-noise`        | White Noise               | White Noise (Bright Hiss)        | Equal energy per frequency        |
| `pink-noise`         | Pink Noise                | Pink Noise (Balanced Rain)       | Equal energy per octave           |
| `red-noise`          | Brown Noise               | Brown Noise (Deep Rumble)        | Brownian motion spectral roll-off |
| `blue-noise`         | Blue Noise                | Blue Noise (High Hiss)           | High-frequency boosted spectrum   |
| `gaussian-noise`     | Gaussian Noise            | Gaussian Noise (Pure Static)     | Gaussian amplitude distribution   |
| `sine`               | Pure Tone (Sine)          | Pure Tone (Sine Wave 440Hz)      | Clean fundamental tone (440Hz)    |
| `square`             | Retro Buzz (Square)       | Retro Buzz (Square Wave)         | Odd-harmonic square wave          |
| `saw`                | Synth Texture (Saw)       | Synth Texture (Sawtooth Wave)    | Full-harmonic sawtooth wave       |
| `triangle`           | Soft Tone (Triangle)      | Soft Tone (Triangle Wave)        | Rounded triangle tone             |
| `ticks`              | Rhythmic Ticks            | Rhythmic Ticks (Clock/Metronome) | Steady rhythmic pulse             |

All profile identifiers and volume multipliers are constrained in the GSettings XML schema (`<choices>` / `<range>`) and re-validated in JavaScript via `src/core/config.js` immediately prior to process execution.

### D. Quick Settings Integration (`src/ui/indicator.js`)

The runtime-only UI module exposes `GenerativeNoiseIndicator` and encapsulates `GenerativeNoiseToggle`, wired to `extension.js` through explicit callbacks (`onToggle`, `onSelectProfile`, `isLoggingEnabled`, `gettext`):

- **`GenerativeNoiseIndicator` (`QuickSettings.SystemIndicator`):** Manages the top-panel status tray icon (hidden when stopped, visible while playing) and owns `this.quickToggle` inside `this.quickSettingsItems`. Registered defensively in `extension.js` via `Main.panel?.statusArea?.quickSettings?.addExternalIndicator()`.
- **`GenerativeNoiseToggle` (`QuickSettings.QuickMenuToggle`):** Displays the localized short name (`title`), current `gicon`, `accessibleName`, and attached dropdown submenu listing all 10 profiles stored in a prototype-safe `Map` (`_menuItems`). Clicking the toggle starts or stops playback.
- **Native Ornaments & Header Interaction:** Active submenu items use `setOrnament(PopupMenu.Ornament.CHECK)` / `NONE` alongside the namespaced `.generative-noise-active-profile` CSS class. The submenu header icon (`this.menu?._headerIcon`) is hooked defensively for primary pointer release (`Clutter.BUTTON_PRIMARY`) and touch end (`Clutter.EventType.TOUCH_END`), storing the exact connected actor reference (`_headerIconActor`) and disconnecting its signal handlers _before_ calling `this.menu.setHeader()` on icon updates.
- **Centralized UI Synchronization:** `extension.js` routes all runtime UI updates through a single `_syncIndicator()` helper reading `Boolean(this._streamManager?.isPlaying)`, `_currentNoiseName`, and `_currentNoiseType`, keeping the panel tray icon, toggle state, and submenu checkmark consistent across start, stop, profile switches, unexpected exits, and sleep/wake transitions.

#### Bundled Status Icon Styles (`icons/scalable/status/`)

| Style Key (`key`) | SVG Filename                                   | Label (`ICON_OPTIONS`)                               |
| :---------------- | :--------------------------------------------- | :--------------------------------------------------- |
| `medium-sharp`    | `generative-noise-medium-sharp-symbolic.svg`   | Equalizer Towers - Medium LED & Sharp Wave (Default) |
| `medium-wave`     | `generative-noise-medium-wave-symbolic.svg`    | Equalizer Towers - Medium LED & Smooth Wave          |
| `compact-sharp`   | `generative-noise-compact-sharp-symbolic.svg`  | Equalizer Towers - Compact Micro & Sharp Wave        |
| `compact-wave`    | `generative-noise-compact-wave-symbolic.svg`   | Equalizer Towers - Compact Micro & Smooth Wave       |
| `solid-sharp`     | `generative-noise-solid-sharp-symbolic.svg`    | Solid Towers - Sharp Wave                            |
| `solid-centered`  | `generative-noise-solid-centered-symbolic.svg` | Solid Towers - Centered (No Baseline)                |
| `default`         | `generative-noise-symbolic.svg`                | Minimal - Standard Symbolic (No Segments)            |

If a directory handle cannot resolve a `Gio.File`, `resolveIconGIcon()` returns `Gio.icon_new_for_string('audio-volume-high-symbolic')`.

### E. Process Supervision & Watchdogs (`src/audio/streamManager.js`)

Encapsulated in the Shell- and GTK-independent `AudioStreamManager` class, background GStreamer streams report state changes via `onStateChanged(isPlaying)` and categorized startup errors (`'missing-binary'` or `'spawn-failed'`) via `onError(kind, error)` so `extension.js` displays localized `Main.notifyError()` banners only when playback is initiated:

- **Pinned Binary Resolution:** Searches `TRUSTED_GST_PATHS` in order (`/usr/bin/gst-launch-1.0`, `/bin/gst-launch-1.0`, `/run/current-system/sw/bin/gst-launch-1.0`, `/usr/local/bin/gst-launch-1.0`) via `GLib.file_test(..., IS_EXECUTABLE)` and caches the match.
- **Isolated Spawning:** Uses `Gio.SubprocessLauncher.new(STDOUT_SILENCE | STDERR_SILENCE)`, assigns `PATH` to `SANITIZED_SUBPROCESS_PATH` (`/usr/bin:/bin:/run/current-system/sw/bin`), re-validates `noiseType` and `volume` (`toFixed(4)`), and spawns the 8-element `argv` via `launcher.spawnv(argv)`.
- **Cancellable Child Reaping & Safe Exit Decoding:** `wait_async()` binds a dedicated `Gio.Cancellable` (`_waitCancellable`), returns early on `Gio.IOErrorEnum.CANCELLED`, and guards `proc.get_if_exited()` before calling `proc.get_exit_status()` (falling back to `proc.get_if_signaled()` / `proc.get_term_sig()` for signal terminations).
- **Stale-Callback Identity Guard:** When switching profiles or restarting on volume change, the async exit handler checks `!this._destroyed && !waitCancellable.is_cancelled() && this._subprocess === activeSubprocess` before updating `_isPlaying` or notifying `onStateChanged`.
- **Direct Signal Delivery & Idempotent Teardown:** Uses `send_signal(15)` (`SIGTERM`) during normal stops (`stop(false)`) and `force_exit()` (`SIGKILL`) on `destroy()`, missing-binary cleanup, or post-spawn error recovery (`stop(true)`). Subsequent `start()` calls after `destroy()` are no-ops returning `false`.

### F. Suspend & Resume Intelligence (`src/system/powerMonitor.js`)

Encapsulated in the Shell- and GTK-independent `PowerMonitor` class:

- Constructs the `org.freedesktop.login1.Manager` system bus proxy asynchronously with `Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_AUTO_START`.
- Captures a per-invocation `Gio.Cancellable` and checks `!this._destroyed && !cancellable.is_cancelled() && this._proxyCreationCancellable === cancellable` upon `new_for_bus_finish()`, silently ignoring `Gio.IOErrorEnum.CANCELLED` and calling `_disconnectProxy()` defensively before attaching the new proxy.
- Unpacks `PrepareForSleep` parameters strictly through `parsePrepareForSleepVariant()`, verifying `GLib.VariantType('(b)')` before dispatching `onSleep` (`true`) or `onWake` (`false`).
- In `extension.js`, `_onSystemSleep()` stops an active stream and sets `_wasPlayingBeforeSleep = true`; `_onSystemWake()` clears the flag and restarts playback if it was set. Manual `_togglePlayback()` and `disable()` also reset `_wasPlayingBeforeSleep = false`.

### G. Preferences Window (`prefs.js`)

`GenerativeNoisePreferences` builds a `780×620` Libadwaita `Adw.PreferencesWindow` containing one `Adw.PreferencesPage` organized into three `Adw.PreferencesGroup` sections:

1. **Generative Noise Settings:**
   - **Default Noise Profile (`Adw.ComboRow`):** Bound bidirectionally to `noise-type` via `bindStringComboRow()`.
   - **Default Volume (`Adw.ActionRow`):** Hosts a horizontal `Gtk.Scale` (`width_request: 220`, `step_increment: 0.05`, `page_increment: 0.1`, range from `SETTING_RANGES.VOLUME`) attached via `add_suffix()` with `set_activatable_widget()` and `settings.bind(..., Gio.SettingsBindFlags.DEFAULT)`.
2. **Appearance:**
   - **Icon Style (`Adw.ComboRow`):** Bound bidirectionally to `icon-style` with 16px preview icons resolved via `resolveIconGIcon(this.dir, opt.key)`.
3. **Diagnostics:**
   - **Enable Logging (`Adw.SwitchRow`):** Bound via `settings.bind()` to `enable-logging`.
   - **Restore Default Configuration (`Adw.ActionRow`):** Destructive `Reset to Defaults` `Gtk.Button` suffix resetting `PREFERENCE_KEYS` (`noise-type`, `volume`, `icon-style`) and `ENABLE_LOGGING_KEY` (`enable-logging`).

Both `Adw.ComboRow` controls share a single `ChoiceOptionItem` GObject model (construct-only `key`, `label`, and nullable `gicon`), a reusable `createChoiceListFactory(showIcon)` (`Gtk.SignalListItemFactory`), and `bindStringComboRow()`, which handles initial selection lookup, `settings.reset(key)` when an invalid value is encountered, emitter-parameter `notify::selected` callbacks (`(comboRow) => ...` to avoid GObject closure self-capture), and external `changed::<key>` synchronization tracked for cleanup on `close-request` and `destroy`.

### H. Localization & Styling (`gettext`, `stylesheet.css`)

- Canonical labels in `src/core/config.js` remain untranslated at module scope (top-level module evaluation does not initialize extension `gettext` in GNOME Shell 45+) and are translated lazily at runtime via `gettext as _()` in `extension.js` (injected into `GenerativeNoiseIndicator`) and `prefs.js`.
- All UI label assignments use plain-text properties and setters (`title`, `set_text()`) rather than Pango markup.
- `stylesheet.css` uses the extension-namespaced selector `.popup-menu-item.generative-noise-active-profile` inside GNOME Shell's shared global `St.ThemeContext`.

---

## 7. Lifecycle & Resource Ownership Matrix

| Resource / Hook                                                                | Owner Module                                  | Acquired / Attached                                            | Released / Destroyed                                                                                                               |
| :----------------------------------------------------------------------------- | :-------------------------------------------- | :------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `_settings` (`Gio.Settings`) & `_settingsData`                                 | `extension.js`                                | `enable()` via `this.getSettings()` & `createSettingsData()`   | Unconditionally nulled in `disable()`                                                                                              |
| `_settingsChangedId` (`'changed'` signal)                                      | `extension.js`                                | `enable()` via `this._settings.connect('changed', ...)`        | Disconnected and nulled in `disable()`                                                                                             |
| `_volumeRestartTimeoutId` (`GLib.timeout_add`)                                 | `extension.js`                                | `_scheduleVolumeRestart()` (`120ms`)                           | Removed via `GLib.Source.remove()` in `_clearVolumeRestartTimeout()`, `_startAudioStream()`, `_stopAudioStream()`, and `disable()` |
| `_indicator` (`GenerativeNoiseIndicator`)                                      | `extension.js` / `src/ui/indicator.js`        | `enable()` via `addExternalIndicator()`                        | `destroy()` (destroys `quickSettingsItems`) and nulled in `disable()`                                                              |
| Toggle `'clicked'` & 10× `PopupMenuItem` `'activate'`                          | `src/ui/indicator.js`                         | `GenerativeNoiseToggle._init()` via `connectObject(..., this)` | Auto-disconnected on `super.destroy()`; `_menuItems.clear()` and callbacks nulled in `destroy()`                                   |
| `_headerIconActor` (`'button-release-event'`, `'touch-event'`)                 | `src/ui/indicator.js`                         | `_connectHeaderIcon()` on `this.menu?._headerIcon`             | Disconnected in `_disconnectHeaderIcon()` _before_ `menu.setHeader()` and in `destroy()`                                           |
| `_streamManager` & `_subprocess` (`Gio.Subprocess`)                            | `extension.js` / `src/audio/streamManager.js` | `enable()` / `start()` via `launcher.spawnv(argv)`             | `SIGTERM` on `stop(false)`; `force_exit()` (`SIGKILL`) on `stop(true)` / `destroy()` in `disable()` and startup error paths        |
| `_waitCancellable` (`Gio.Cancellable`)                                         | `src/audio/streamManager.js`                  | `start()` passed to `activeSubprocess.wait_async()`            | Cancelled and nulled in `stop()` and `destroy()`                                                                                   |
| `_powerMonitor` (`PowerMonitor`)                                               | `extension.js` / `src/system/powerMonitor.js` | `enable()` + `start()`                                         | `destroy()` and nulled in `disable()`                                                                                              |
| `_proxyCreationCancellable` (`Gio.Cancellable`)                                | `src/system/powerMonitor.js`                  | `start()` (per-invocation instance)                            | Previous cancelled on restart; cancelled and nulled in `destroy()`                                                                 |
| `_loginProxy` & `_prepareForSleepId` (`'g-signal'`)                            | `src/system/powerMonitor.js`                  | Async `Gio.DBusProxy.new_for_bus_finish()` callback            | `_disconnectProxy()` (try/catch around disconnect + unconditional nulling) on replacement and `destroy()`                          |
| Runtime cached fields (`_customGIcon`, `_current*`, `_wasPlayingBeforeSleep`)  | `extension.js`                                | `enable()` and `_onSettingChanged()`                           | Unconditionally nulled / reset to `false` in `disable()`                                                                           |
| Preferences `settingsSignalIds` (`changed::noise-type`, `changed::icon-style`) | `prefs.js`                                    | `fillPreferencesWindow()` via `bindStringComboRow()`           | Disconnected via `disconnectSettingsSignals()` on window `close-request` and `destroy`                                             |

---

## 8. Verification, Packaging & Release Pipeline

### Standalone Headless Verification (`tests/fuzz-config.js`)

Because all non-UI modules under `src/` have zero GNOME Shell or GTK imports, `npm test` (`gjs -m tests/fuzz-config.js`) runs directly in headless CI without a desktop session:

| Suite Section                  | Module(s) Verified           | Invariants & Input Categories                                                                                                                                                                                                                                                        |
| :----------------------------- | :--------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Catalog Consistency**        | `src/core/config.js`         | Parity across `NOISE_PROFILES` / `VALID_NOISE_TYPES` / `NOISE_SHORT_NAMES` and `ICON_OPTIONS` / `VALID_ICON_STYLES` / `ICON_MAP`; default key membership                                                                                                                             |
| **String & Prototype Corpus**  | `src/core/config.js`         | Empty/whitespace strings, NUL bytes, `Object.prototype` keys (`__proto__`, `constructor`, `toString`, `valueOf`, `hasOwnProperty`), path traversal (`../`, absolute paths), 64 KB strings, RTL override characters, non-strings, and valid round-trips                               |
| **Float Boundary & PRNG Loop** | `src/core/config.js`         | `±0.0`, `MIN_VALUE`, `MAX_VALUE`, `EPSILON`, `NaN`, `±Infinity`, `±1e308`, non-numbers, plus a 1,000-iteration deterministic LCG PRNG loop over `sanitizeVolume()` and `buildGstArgv()` (8-element `argv`, regex-checked `wave=` and `volume=`, `TypeError` on invalid binary paths) |
| **Lazy Icon Resolution**       | `src/core/config.js`         | `Gio.ThemedIcon` fallback on `null` directory and safe `Gio.FileIcon` filename resolution on invalid keys                                                                                                                                                                            |
| **D-Bus `GVariant` Corpus**    | `src/core/config.js`         | `null`, `undefined`, non-variant objects, `()`, `(s)`, `(u)`, `(bb)`, and valid `(b)` (`true` / `false`) tuples                                                                                                                                                                      |
| **Settings Accessors**         | `src/settings/data.js`       | Constant parity, null/missing backend defaults, whitelist checks, blank/boolean/symbol/non-finite volume rejection, `-0.0` normalization, clamping, finite numeric-string coercion, and boolean coercion                                                                             |
| **Logger Subprocess Probe**    | `src/utils/logger.js`        | Launches a child `gjs -m` process with `GNOME_GENERATIVE_NOISE_LOGGER_PROBE=1` verifying total suppression when disabled, `[GnomeGenerativeNoise]` prefixing, ASCII/C1 control-character replacement, 256-char truncation, and error/exception formatting                            |
| **Stream Manager Lifecycle**   | `src/audio/streamManager.js` | Initial stopped state, `'missing-binary'` callback, non-whitelisted noise rejection (`'spawn-failed'`), idempotent `destroy()`, and post-destroy `start()` no-op                                                                                                                     |
| **Power Monitor Teardown**     | `src/system/powerMonitor.js` | Idempotent `destroy()` and post-destroy `start()` no-op                                                                                                                                                                                                                              |

### Build & Packaging (`tools/Makefile`)

`make -f tools/Makefile` executes `lint`, `test`, `schemas`, and `clean`, then builds `dist/gnome-generative-noise@kyleabaker.github.com.shell-extension.zip` using `gnome-extensions pack`:

- **Included in bundle:** `metadata.json`, `extension.js`, `prefs.js`, `stylesheet.css`, `src/`, `icons/`, `LICENSE`, and the GSettings schema (`--schema=...`).
- **Excluded from bundle:** `assets/`, `tests/`, `tools/`, `node_modules/`, `README.md`, and documentation files.
- **Read-only builds:** `format` (`prettier --write`) is an explicit developer target decoupled from `format-check`, `lint`, `build`, and `zip` so verification and packaging never rewrite source files in place.

### CI/CD Workflows (`.github/workflows/`)

| Workflow           | Trigger                                        | Token Permissions | Key Steps                                                                                                                                                                                                                     |
| :----------------- | :--------------------------------------------- | :---------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`ci.yaml`**      | `push` (all branches), `pull_request` (`main`) | `contents: read`  | Commit-SHA-pinned actions, Node.js 20 (`npm` cache), `npm ci`, `npm run format:check`, `gjs -m tests/fuzz-config.js`, `make -f tools/Makefile`, uploads `dist/*.zip` artifact (5-day retention)                               |
| **`release.yaml`** | `push` tags matching `v*`                      | `contents: write` | Same verification and build steps as CI, validates `uuid` and `version-name` regex formats before writing `$GITHUB_OUTPUT`, publishes `dist/<uuid>.shell-extension.zip` via `softprops/action-gh-release` (commit-SHA pinned) |
