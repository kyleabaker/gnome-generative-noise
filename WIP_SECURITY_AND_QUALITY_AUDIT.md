# GNOME Generative Noise — Exhaustive Security, Architecture & EGO Quality Audit

- **Target Extension UUID:** `gnome-generative-noise@kyleabaker.github.com`
- **Declared GNOME Shell Versions:** `45`, `46`, `47`, `48`, `49`, `50`, `51` (`metadata.json:5`)
- **Audit Scope:** Full repository single-pass review (`extension.js`, `prefs.js`, `metadata.json`, `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml`, `stylesheet.css`, `icons/scalable/status/*.svg`, `tools/*`, `.github/workflows/*`, `package.json`, `eslint.config.js`, `.gitignore`, `README.md`, `ARCHITECTURE.md`, `AGENTS.md`).

---

## 1. Executive Threat Model & Attack Surface Map

### 1.1 Trust Boundaries

`extension.js` executes directly inside the privileged `gnome-shell` compositor process. On Wayland and X11, `gnome-shell` runs unconfined with full user-session authority: it owns display compositing, input routing, keybindings, notifications, clipboard access, and unconfined child-process spawning. Any code inside `extension.js` that blocks the main loop freezes the entire desktop; any unhandled C-level GLib/GIO critical assertion under `G_DEBUG=fatal-criticals` aborts the user's graphical session; and any unvalidated input crossing into `Gio.Subprocess` escapes sandbox boundaries that restrict confined session clients (such as Flatpak or Snap apps).

Based strictly on the repository files, four trust boundaries cross into or out of `gnome-shell`:

1. **Dconf / `GSettings` Shared Session Configuration Boundary (`prefs.js` / Session Clients -> `extension.js`):**
   - `extension.js:345-347` and `prefs.js:89-91` share schema `org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise`.
   - Any process in the user session with dconf write access (the GTK4 `prefs.js` subprocess, `gsettings`/`dconf` CLI, or a sandboxed app granted dconf access) can mutate `noise-type`, `icon-style`, or `volume` at arbitrary frequency and with any value permitted by the compiled `gschema.xml`.
2. **System D-Bus Power Management Boundary (`org.freedesktop.login1` -> `extension.js`):**
   - `extension.js:604-643` connects to `Gio.BusType.SYSTEM` (`org.freedesktop.login1`, `/org/freedesktop/login1`, `org.freedesktop.login1.Manager`) and listens via `'g-signal'` for `PrepareForSleep` (`extension.js:620-635`).
   - System-bus signals cross from `systemd-logind` (privileged system daemon) into `gnome-shell` asynchronous main-loop callbacks.
3. **Child Process & `$PATH` Execution Boundary (`extension.js` -> `gst-launch-1.0` -> PipeWire/PulseAudio):**
   - `extension.js:337` probes `$PATH` via `GLib.find_program_in_path('gst-launch-1.0')`, and `extension.js:509-520` spawns `'gst-launch-1.0'` via `Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE)` inheriting `gnome-shell`'s environment, `$PATH`, working directory, and `stdout`/`stderr` file descriptors.
4. **Filesystem Asset & Build/Release Supply-Chain Boundary (`icons/`, `schemas/`, `.github/workflows/`, `tools/`):**
   - `extension.js:445-451` and `prefs.js:250-255` resolve SVG icons from `icons/scalable/status/` inside the extension directory.
   - `.github/workflows/ci.yaml` and `.github/workflows/release.yaml` build and publish distributable `.zip` bundles consumed by `gnome-extensions install`.

### 1.2 Enumerated External Inputs & Entry Points

| Surface Category                                   | Exact Location                                                                                   | Input / Mechanism                                                                     | Trust Level & Validation Status                                                                                                                                                                |
| :------------------------------------------------- | :----------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`GSettings` Key (`noise-type`)**                 | `schemas/...gschema.xml:7-13`<br>`extension.js:367-370, 394-410, 498-502`<br>`prefs.js:159-170`  | String (`type="s"`), default `'white-noise'`                                          | **Partially hardened:** Checked against `VALID_NOISE_TYPES` `Set` in JS, but unconstrained (`type="s"`, no `<choices>`) in XML schema; one-way bound in `prefs.js`.                            |
| **`GSettings` Key (`icon-style`)**                 | `schemas/...gschema.xml:14-21`<br>`extension.js:350-355, 419-428, 442-456`<br>`prefs.js:309-322` | String (`type="s"`), default `'medium-sharp'`                                         | **Partially hardened:** Checked against `VALID_ICON_STYLES` at callers, but unconstrained in XML schema; `_resolveIcon()` indexes plain prototype-bearing `ICON_MAP` without internal guard.   |
| **`GSettings` Key (`volume`)**                     | `schemas/...gschema.xml:22-28`<br>`extension.js:373-377, 411-418, 515`<br>`prefs.js:179-197`     | Double (`type="d"`), default `0.7`                                                    | **Weakly bounded / unthrottled:** No `<range>` in XML schema; `!Number.isNaN()` admits `±Infinity`; continuous `Gtk.Scale` updates spawn unbounded subprocesses on main thread.                |
| **System D-Bus Signal**                            | `extension.js:604-635`                                                                           | `org.freedesktop.login1.Manager` `PrepareForSleep`                                    | **Unvalidated `GVariant`:** Proxy created with `g-interface-info = null` and `Gio.DBusProxyFlags.NONE`; `parameters.get_child_value(0).get_boolean()` lacks signature check.                   |
| **Subprocess Execution & Exit**                    | `extension.js:337, 509-546, 581-592`                                                             | `GLib.find_program_in_path`, `Gio.Subprocess.new`, `wait_async`, `send_signal(15)`    | **Multiple lifecycle/TOCTOU gaps:** Unqualified `'gst-launch-1.0'` searched via `$PATH`; `wait_async(null, ...)` uncancellable; `proc.get_exit_status()` called without `get_if_exited()`.     |
| **Filesystem Reads**                               | `extension.js:445-451`<br>`prefs.js:250-255`<br>`icons/scalable/status/*.svg`                    | `this.dir.resolve_relative_path(...)`, `iconFile?.query_exists(null)`, `Gio.FileIcon` | **Synchronous main-thread I/O:** `query_exists(null)` blocks Mutter main loop. All 7 bundled SVGs are static vector paths (`fill="currentColor"`) with no `<script>` or external `xlink:href`. |
| **Environment Variables**                          | `extension.js:337, 520`                                                                          | Implicit `$PATH` & GStreamer env vars (`GST_PLUGIN_PATH`, etc.)                       | **Implicitly inherited:** `Gio.Subprocess.new` inherits `gnome-shell` process environment and `$PATH`.                                                                                         |
| **Network / Clipboard / Windows / Exported D-Bus** | N/A                                                                                              | None (`Soup`, `St.Clipboard`, `Meta.Window`, `Gio.DBusExportedObject` absent)         | **Absent (Confirmed):** Zero network sockets, clipboard reads, window-title readers, `eval()`, `new Function()`, or dynamic `import()`.                                                        |

### 1.3 Session Mode Exposure (`unlock-dialog` Evaluation)

Inspection of `metadata.json:1-10` confirms `"session-modes"` is **not declared**:

```json
{
  "uuid": "gnome-generative-noise@kyleabaker.github.com",
  "name": "GNOME Generative Noise",
  "description": "Procedural ambient noise generator using GStreamer math synthesis. Supports multiple noise profiles with persistent settings, sleep/wake awareness, and process watchdogs.",
  "shell-version": ["45", "46", "47", "48", "49", "50", "51"],
  "settings-schema": "org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise",
  "gettext-domain": "gnome-generative-noise",
  "url": "https://github.com/kyleabaker/gnome-generative-noise",
  "version": 1
}
```

- **Default Behavior:** GNOME Shell defaults omitted `session-modes` to `["user"]`. When the screen locks (`sessionMode` transitions from `'user'` to `'unlock-dialog'`), GNOME Shell automatically invokes `extension.disable()` (`extension.js:655-688`), and invokes `extension.enable()` (`extension.js:335-434`) when the user unlocks the session.
- **Security & Functional Consequences While Locked:**
  1. Quick Settings UI is **not** exposed on the lock screen under normal operation (`this._indicator.destroy()` at `extension.js:659`).
  2. However, if a rapid `enable()` -> `disable()` -> `enable()` cycle triggers the async D-Bus proxy race (`[HIGH-02]`), an orphaned `this._loginProxy` `'g-signal'` handler remains active across `unlock-dialog` transitions (`extension.js:617-635`).
  3. If `gst-launch-1.0` hangs on `SIGTERM` during a deadlocked audio sink (`[HIGH-04]`), `disable()` sets `this._subprocess = null` (`extension.js:589`) without `SIGKILL`, leaving audio playing while the screen is locked with no UI or handle to stop it.
  4. Conversely, because GNOME locks the screen upon suspend, `disable()` resets `this._wasPlayingBeforeSleep = false` (`extension.js:687`) and disconnects `_loginProxy`, breaking automatic sleep/wake playback recovery (`[MEDIUM-04]`).

---

## 2. Adversarial Security Audit (Attacker's Perspective)

### 2.1 Injection & Command Execution

- **Shell Command Injection (Mitigated):** `extension.js:509-520` constructs an explicit `argv` array passed to `Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE)` (which invokes `g_spawn_async_with_pipes` / `execvp` directly without `/bin/sh -c`). No `GLib.spawn_command_line_async`, `GLib.spawn_command_line_sync`, `eval()`, `new Function()`, or dynamic `import()` calls exist anywhere in the repository.
- **GStreamer Pipeline Argument Injection (Mitigated for `noise-type`; Hardening Gap for `volume`):**
  - `this._currentNoiseType` is checked against `VALID_NOISE_TYPES` (`Set` of 10 static strings, `extension.js:103`) at load (`extension.js:368`), on `GSettings` change (`extension.js:396`), and immediately prior to `argv` construction (`extension.js:498`). Even if an arbitrary string is written to dconf, `wave=${this._currentNoiseType}` cannot receive unwhitelisted tokens.
  - `this._currentVolume` (`extension.js:515`: `` `volume=${this._currentVolume.toFixed(4)}` ``) lacks a matching pre-spawn `Number.isFinite()` guard in `_startAudioStream()` (`[LOW-02]`), though callers currently clamp numeric values.
- **Pango Markup, CSS & SVG Injection (Mitigated):**
  - UI text assignments use plain-text properties/setters (`this.title = noiseName` at `extension.js:240`, `item.label.text = ...` at `extension.js:247, 250`, `label.set_text(...)` at `prefs.js:147, 298`) rather than `clutter_text.set_markup()` or `Gtk.Label.set_markup()`.
  - All 7 SVG files under `icons/scalable/status/` contain only static `<svg>`, `<g>`, `<rect>`, and `<path>` elements with `fill="currentColor"`—no embedded `<script>`, `<foreignObject>`, external stylesheets, or XML `<!ENTITY>` declarations.

### 2.2 Auth, Privilege & Boundary Bypasses

- **Unqualified Binary Lookup via `$PATH` (`extension.js:337, 510, 520` — `[MEDIUM-08]`):** `enable()` calls `GLib.find_program_in_path('gst-launch-1.0')` solely as a boolean check (`extension.js:337`), discarding the resolved path, and `_startAudioStream()` passes `'gst-launch-1.0'` as `argv[0]` (`extension.js:510`). Every playback start performs a fresh `$PATH` traversal inside unconfined `gnome-shell`. If `gnome-shell`'s `$PATH` includes a user-writable directory (such as `~/.local/bin`) that is also writable by a confined Flatpak/Snap application (e.g., `filesystem=home` or `filesystem=~/.local/bin`), placing an executable named `gst-launch-1.0` there achieves sandbox escape into the unconfined compositor security context upon next audio toggle or system resume.
- **Relative Path Lookup & Prototype Property Indexing in `_resolveIcon()` (`extension.js:23-31, 442-456` — `[LOW-01]`):** `ICON_MAP` is a plain object inheriting from `Object.prototype`. Inside `_resolveIcon(styleKey)`, `ICON_MAP[styleKey]` is evaluated without `Object.hasOwn()` or `VALID_ICON_STYLES.has(styleKey)`. If called directly with `'toString'` or `'constructor'`, `ICON_MAP[styleKey]` evaluates to a truthy function object coerced into a path string passed to `this.dir.resolve_relative_path(...)`.
- **Inherited Stdio Descriptors (`extension.js:520`):** `Gio.SubprocessFlags.NONE` causes every `gst-launch-1.0` child to inherit `gnome-shell`'s `stdout`/`stderr`, writing verbose pipeline state logs directly into the user's `systemd-journald` stream on every spawn.
- **CI/CD Release Pipeline Privilege Exposure (`.github/workflows/release.yaml:8-9, 30, 36, 48` — `[MEDIUM-11]`):** The release workflow grants `permissions: contents: write` while running unlocked `npm install`, executing `prettier --write` (`make -f tools/Makefile`), and invoking third-party `softprops/action-gh-release@v3` by mutable tag instead of an immutable commit SHA.

### 2.3 Malformed & Hostile Inputs

- **Unconstrained `GSettings` Schema (`schemas/...gschema.xml:7-28` — `[MEDIUM-10]`):** Neither `noise-type` nor `icon-style` defines `<choices>`, and `volume` omits `<range min="0.0" max="1.0"/>`. Any local client can store multi-megabyte strings, control characters, `NaN`, or `±Infinity` in dconf.
- **`±Infinity` Volume Handling (`extension.js:373-377, 412-415` — `[LOW-02]`):** `typeof rawVolume === 'number' && !Number.isNaN(rawVolume)` evaluates to `true` for `Infinity` and `-Infinity`. `Infinity` clamps via `Math.min(1.0, Infinity)` to `1.0` (0 dBFS full-scale digital synthesis, startlingly loud on `sine`/`square` profiles) rather than rejecting non-finite floats back to the `0.7` default.
- **Unvalidated `GVariant` Tuple on System D-Bus (`extension.js:604-626` — `[MEDIUM-09]`):** `Gio.DBusProxy.new_for_bus` passes `null` for `g-interface-info`, disabling GIO's automatic signal signature verification. Line `624-626` executes `parameters.get_child_value(0).get_boolean()` without checking `parameters?.is_of_type(new GLib.VariantType('(b)'))`. An empty tuple `()` or non-boolean payload triggers a C-level `GLib-CRITICAL` assertion failure (`g_variant_get_child_value` / `g_variant_get_boolean`).
- **Unchecked `proc.get_exit_status()` on Signal Termination (`extension.js:544` — `[HIGH-03]`):** When `gst-launch-1.0` is killed by a signal (e.g., `SIGKILL`, `SIGSEGV`, `SIGABRT`, or OOM killer), `WIFEXITED(status)` is false. Calling `proc.get_exit_status()` unconditionally triggers `GLib-GIO-CRITICAL **: g_subprocess_get_exit_status: assertion 'WIFEXITED (status)' failed` inside `gnome-shell` (fatal crash if `G_DEBUG=fatal-criticals` is enabled).

### 2.4 Race Conditions & Async Lifecycle Flaws

1. **Unthrottled `changed::volume` Subprocess Storm (`extension.js:411-418`, `prefs.js:192-197` — `[HIGH-01]`):** Continuous bidirectional `Gtk.Scale` updates emit dozens of `changed::volume` events per second, each calling `_startAudioStream()` synchronously on the compositor thread (`fork()`/`execve()`), firing `SIGTERM` at the prior process and immediately dropping `this._subprocess = null` before reaping completes.
2. **Async `login1` D-Bus Proxy Creation Race Across `disable()`/`enable()` (`extension.js:601-643, 669-684` — `[HIGH-02]`):** `_setupPowerManagerListener()` guards its async callback with `if (!this._settings) return;` (`extension.js:617`) rather than checking whether its `Gio.Cancellable` was cancelled. Across a rapid `enable()` (#1) -> `disable()` (#1) -> `enable()` (#2) sequence where Task #1 completed in the main-context queue prior to `cancel()`, `this._settings` is non-null again (recreated by `enable()` #2). Callback #1 connects `proxy1`, and Callback #2 subsequently overwrites `this._loginProxy` and `this._prepareForSleepId` without disconnecting `proxy1`, permanently leaking `proxy1`'s `'g-signal'` handler.
3. **Post-Spawn Exception Orphan & Hung-Sink Leak (`extension.js:520-555, 581-592` — `[HIGH-04]`):** If `Gio.Subprocess.new()` succeeds (`extension.js:520`) and any subsequent statement in the `try` block throws (`extension.js:523-546`, e.g., `this._indicator` is `null`), the `catch` block (`extension.js:547-555`) sets `this._subprocess = null` without terminating the child process. Likewise, `_stopAudioStream()` sends only `SIGTERM` (`15`) and immediately nulls `this._subprocess` (`extension.js:584, 589`) with no `force_exit()` (`SIGKILL`) fallback if the audio sink hangs.
4. **Uncancelled `wait_async(null, ...)` (`extension.js:533` — `[MEDIUM-07]`):** Passing `null` as the `Gio.Cancellable` keeps the async wait closure (capturing `this` and `activeSubprocess`) alive after `disable()` until child exit.
5. **Inverted Signal Disconnection Order in `updateIcon()` (`extension.js:223-230` — `[MEDIUM-06]`):** `this.menu.setHeader(...)` (`extension.js:226`) executes _before_ `this._connectHeaderIcon()` -> `this._disconnectHeaderIcon()` (`extension.js:228, 190`). If `setHeader` replaces `this.menu._headerIcon`, `disconnect(this._headerIconSignalId)` runs against the wrong `St.Icon` instance, emitting an uncaught C-level `GLib-GObject-CRITICAL` warning.
6. **TOCTOU Binary Existence Check (`extension.js:337` vs `extension.js:520` — `[MEDIUM-08]`):** `gst-launch-1.0` is checked once during `enable()` and spawned arbitrarily later by bare name in `_startAudioStream()`.

### 2.5 Vulnerability Chaining Analysis

#### Chain A (Confirmed — MEDIUM + MEDIUM -> HIGH Compositor & Audio Subsystem DoS)

1. **Hop 1 (`schemas/...gschema.xml:22-28` & `prefs.js:179-197`):** `volume` has no schema constraints and is bound directly via `settings.bind('volume', volumeScale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT)` without debouncing (`Gtk.Scale` writes on every pointer-motion frame at 60–144+ Hz, or a local script loops `dconf write`).
2. **Hop 2 (`extension.js:411-418`):** Each `changed` signal for `'volume'` while `this._isPlaying === true` synchronously invokes `this._startAudioStream()` on the `gnome-shell` main thread.
3. **Hop 3 (`extension.js:581-590` & `extension.js:520-533`):** `_stopAudioStream()` sends `SIGTERM` and immediately discards `this._subprocess = null`; `_startAudioStream()` synchronously executes `Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE)` (`fork()`/`execve()` in the compositor process) with inherited stdout/stderr and queues another uncancellable `wait_async(null, ...)` task.
4. **Combined Impact:** Dragging the volume slider for a few seconds spawns hundreds of overlapping `gst-launch-1.0` processes, stalls Mutter frame rendering via main-thread `fork()`, exhausts PipeWire/PulseAudio client sockets, and floods `systemd-journald` (`[HIGH-01]`).

#### Chain B (Confirmed — HIGH Race + HIGH Error-Path Leak -> Unstoppable Orphan Audio Process on Lock Screen)

1. **Hop 1 (`extension.js:603-620`):** A rapid `enable()` -> `disable()` -> `enable()` cycle triggers the `_setupPowerManagerListener()` race (`[HIGH-02]`), leaving `proxy1` permanently connected to `org.freedesktop.login1.Manager` even after a later `disable()` (such as screen lock) sets `this._indicator = null` (`extension.js:660`).
2. **Hop 2 (`extension.js:627-633`):** If `_wasPlayingBeforeSleep` was latched prior to `PrepareForSleep(false)` (or across duplicate proxy handlers), `proxy1` invokes `this._startAudioStream()` (`extension.js:631`) while disabled/locked (`this._indicator === null`).
3. **Hop 3 (`extension.js:520-555`):** `Gio.Subprocess.new(argv, ...)` (`extension.js:520`) spawns `gst-launch-1.0`, then `this._indicator.updateIndicatorState(...)` (`extension.js:523`) throws `TypeError: can't access property "updateIndicatorState", this._indicator is null`. The `catch (e)` block (`extension.js:547-555`) logs an error, posts `Main.notifyError`, and sets `this._subprocess = null` **without terminating the running subprocess** (`[HIGH-04]`).
4. **Combined Impact:** Audio plays continuously while the screen is locked and cannot be stopped via the extension UI or `disable()`, requiring manual `pkill gst-launch-1.0` from a terminal.

#### Chain C (Confirmed — LOW `$PATH` Trust + MEDIUM TOCTOU -> Sandboxed App Compositor Escape)

1. **Hop 1 (`extension.js:337`):** `GLib.find_program_in_path('gst-launch-1.0')` discards the resolved path string.
2. **Hop 2 (`extension.js:509-520, 631`):** `Gio.Subprocess.new(['gst-launch-1.0', ...], ...)` resolves `argv[0]` dynamically via `gnome-shell`'s `$PATH` whenever the user clicks the toggle or the system wakes from sleep (`PrepareForSleep(false)`).
3. **Combined Impact:** Where `~/.local/bin` precedes `/usr/bin` in the session `$PATH`, a Flatpak/Snap app with write access to `~/.local/bin` can drop a binary named `gst-launch-1.0` and achieve unconfined execution as a child of `gnome-shell` (`[MEDIUM-08]`).

#### Chain D (Confirmed — MEDIUM Unlocked CI Install + MEDIUM Mutable Action Tags -> Release Supply-Chain Compromise)

1. **Hop 1 (`.github/workflows/release.yaml:8-9, 30`):** Tag push `v*` triggers a workflow with `permissions: contents: write` that runs `npm install` (resolving floating `^` ranges in `package.json:25-34` instead of locked `npm ci`).
2. **Hop 2 (`tools/Makefile:71-79, 93-109` & `.github/workflows/release.yaml:36, 48`):** `make -f tools/Makefile` runs `prettier --write` over `extension.js` and `prefs.js` before packaging `dist/${UUID}.zip`, which mutable tag `softprops/action-gh-release@v3` publishes to GitHub Releases (`README.md:117-121` instructs users to pipe the latest release asset directly into `gnome-extensions install --force`).

---

## 3. Fuzzing & Edge-Case Input Analysis

### 3.1 Fuzz-Worthy Entry Points & Input Classes

| Target Function & Location                                                      | Signature                                               | Why Fuzz-Worthy                                                                                           | Concrete Defensive QA Input Classes                                                                                                                                                                                                                            |
| :------------------------------------------------------------------------------ | :------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`_resolveIcon`**<br>`extension.js:442-456`                                    | `_resolveIcon(styleKey)`                                | Indexes prototype-bearing `ICON_MAP[styleKey]` and feeds output to `this.dir.resolve_relative_path(...)`. | `Object.prototype` keys (`'__proto__'`, `'constructor'`, `'toString'`, `'valueOf'`), relative traversal strings (`'../../metadata.json'`, `'/'`), null bytes (`'default\0'`), empty string `''`, `null`, `undefined`, oversized strings (`'a'.repeat(65536)`). |
| **GSettings Deserializers**<br>`extension.js:350-379`<br>`extension.js:391-430` | `(settings, key) => void`                               | Primary IPC boundary from dconf/`prefs.js` controlling subprocess `argv` and UI state.                    | IEEE-754 special doubles (`NaN`, `+Infinity`, `-Infinity`, `-0.0`, `Number.MIN_VALUE`, `Number.MAX_VALUE`, `-1e308`, `0.30000000000000004`), rapid 500-event alternating `noise-type`/`volume` floods, non-ASCII / RTL / zero-width UTF-8 strings.             |
| **`_startAudioStream`**<br>`extension.js:492-556`                               | `_startAudioStream()`                                   | Constructs `gst-launch-1.0` `argv` and manages `Gio.Subprocess` + async reaping state machine.            | Mutated internal state (`_currentVolume = NaN`, `Infinity`, `null`, `'0.5'`; `_currentNoiseType = ''`, `'__proto__'`), `_indicator = null` post-teardown invocation, rapid re-entrant calls before `wait_async` resolves, signal-killed child exit status.     |
| **`login1` Signal Handler**<br>`extension.js:620-635`                           | `(_proxy, _senderName, signalName, parameters) => void` | Unpacks untyped `GLib.Variant` from D-Bus `'g-signal'` without `GDBusInterfaceInfo`.                      | Empty tuple `new GLib.Variant('()', [])`, wrong primitive types `'(s)'`, `'(u)'`, `'(y)'`, nested variant `'(v)'`, multi-element tuple `'(bb)'`, `null` parameters, repeated `true -> true` or `false -> false` transitions without matching pair.             |
| **`updateState`**<br>`extension.js:238-255`                                     | `updateState(isPlaying, noiseName, noiseType)`          | Iterates `this._menuItems` and `this._profileLabels` plain objects and mutates Clutter actor labels.      | Prototype keys for `noiseType` (`'toString'`, `'hasOwnProperty'`), `null`/`undefined` `noiseName`, rapid boolean toggling.                                                                                                                                     |
| **`fillPreferencesWindow` Lookups**<br>`prefs.js:159-170`<br>`prefs.js:309-322` | `findIndex((p) => p.key === currentType)`               | Synchronizes persisted `GSettings` strings with `Adw.ComboRow` indices.                                   | Out-of-whitelist persisted GSettings strings (`'invalid'`, `''`) verifying index `0` write-back behavior, rapid external GSettings mutations while preferences window is open.                                                                                 |

### 3.2 Defensive Standalone GJS Property-Testing / Fuzzing Harness Outline (`gjs -m`)

Currently, `extension.js:12-16` imports `gi://Clutter` and `resource:///org/gnome/shell/...` at module top level, preventing standalone execution outside `gnome-shell`. By extracting pure validation, `argv` construction, and `GVariant` parsing into a shell-independent ESM module (e.g., `core/config.js`—see Section 6.2), the following defensive standalone `gjs -m` harness (`tests/fuzz-config.js`) can run directly in headless CI (`gjs -m tests/fuzz-config.js`) with zero GNOME Shell session required:

```js
#!/usr/bin/env -S gjs -m
/**
 * @file tests/fuzz-config.js
 * @brief Defensive standalone GJS property & boundary test harness for CI/QA.
 *        Validates sanitization, argv invariants, prototype-safety, and GVariant decoding.
 */

import GLib from 'gi://GLib';
import {
  VALID_NOISE_TYPES,
  VALID_ICON_STYLES,
  sanitizeNoiseType,
  sanitizeIconStyle,
  sanitizeVolume,
  resolveIconFilename,
  buildGstArgv,
  parsePrepareForSleepVariant,
} from '../core/config.js';

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED] ${message}`);
  }
}

// 1. Adversarial & boundary string corpus (non-weaponized QA vectors)
const STRING_CORPUS = [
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

for (const candidate of STRING_CORPUS) {
  const safeNoise = sanitizeNoiseType(candidate);
  assert(
    VALID_NOISE_TYPES.has(safeNoise),
    `sanitizeNoiseType leaked invalid value: ${String(safeNoise)}`
  );

  const safeStyle = sanitizeIconStyle(candidate);
  assert(
    VALID_ICON_STYLES.has(safeStyle),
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
}

// 2. IEEE-754 floating-point boundary & PRNG property corpus for volume + argv
const FLOAT_CORPUS = [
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
  FLOAT_CORPUS.push((seed / 0xffffffff) * 4.0 - 2.0);
}

for (const rawVol of FLOAT_CORPUS) {
  const vol = sanitizeVolume(rawVol);
  assert(
    typeof vol === 'number' && Number.isFinite(vol) && vol >= 0.0 && vol <= 1.0,
    `sanitizeVolume failed bounds invariant for ${String(rawVol)} -> ${String(vol)}`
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

// 3. Malformed D-Bus GVariant corpus for PrepareForSleep
const VARIANT_CORPUS = [
  { variant: null, expected: null },
  { variant: new GLib.Variant('()', []), expected: null },
  { variant: new GLib.Variant('(s)', ['true']), expected: null },
  { variant: new GLib.Variant('(u)', [1]), expected: null },
  { variant: new GLib.Variant('(bb)', [true, false]), expected: null },
  { variant: new GLib.Variant('(b)', [true]), expected: true },
  { variant: new GLib.Variant('(b)', [false]), expected: false },
];

for (const { variant, expected } of VARIANT_CORPUS) {
  const parsed = parsePrepareForSleepVariant(variant);
  assert(
    parsed === expected,
    `Variant mismatch for ${variant?.get_type_string() ?? 'null'}: got ${parsed}`
  );
}

print('[PASS] All defensive property and boundary invariants held.');
```

---

## 4. Consolidated Findings by Severity

### CRITICAL

_None identified._ The codebase avoids shell command string evaluation (`GLib.spawn_command_line_*`), avoids `eval()`/`Function()`, restricts `noise-type` against a static `Set` prior to `Gio.Subprocess.new()`, uses plain-text UI setters rather than Pango markup, and does not enable `unlock-dialog` session mode in `metadata.json`.

---

### HIGH

#### `[HIGH-01]` Unthrottled `volume` Updates Trigger Main-Thread `Gio.Subprocess` Fork Storm and Journal Flood

- **Location:** `extension.js:411-418`, `extension.js:520-533`, `extension.js:581-590`, `prefs.js:179-197`
- **Verbatim Evidence:**

```js
// prefs.js:192-197
settings.bind(
  'volume',
  volumeScale.adjustment,
  'value',
  Gio.SettingsBindFlags.DEFAULT
);
```

```js
// extension.js:411-418
        } else if (key === 'volume') {
          const newVol = settings.get_double('volume');
          if (typeof newVol === 'number' && !Number.isNaN(newVol)) {
            this._currentVolume = Math.max(0.0, Math.min(1.0, newVol));
            if (this._isPlaying) {
              this._startAudioStream();
            }
          }
```

```js
// extension.js:520
this._subprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
```

- **Mechanism & Impact:** `prefs.js:192-197` binds `volumeScale.adjustment.value` continuously to `GSettings` without debouncing. Dragging the slider while audio is playing (or writing rapidly to dconf from a local process) emits 60–144+ `changed` signals per second. Every signal synchronously executes `_startAudioStream()` on the Mutter compositor main thread: sending `SIGTERM` without waiting for exit, leaking temporary `wait_async(null, ...)` closures, calling `fork()`/`execve()` (`Gio.Subprocess.new`) on the frame-clock thread, opening dozens of simultaneous PipeWire/PulseAudio streams, and flooding `systemd-journald` via inherited `stdout`/`stderr` (`Gio.SubprocessFlags.NONE`).
- **Remediation:** Debounce volume restarts in `extension.js` with a tracked `GLib.timeout_add` source (cleaned up in `disable()`), and silence child `stdout` via `Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -362,6 +362,7 @@
     this._prepareForSleepId = null;
     this._settingsChangedId = null;
     this._proxyCreationCancellable = null;
+    this._volumeRestartTimeoutId = null;
@@ -413,7 +414,16 @@
           if (typeof newVol === 'number' && Number.isFinite(newVol)) {
             this._currentVolume = Math.max(0.0, Math.min(1.0, newVol));
             if (this._isPlaying) {
-              this._startAudioStream();
+              if (this._volumeRestartTimeoutId) {
+                GLib.Source.remove(this._volumeRestartTimeoutId);
+              }
+              this._volumeRestartTimeoutId = GLib.timeout_add(
+                GLib.PRIORITY_DEFAULT,
+                120,
+                () => {
+                  this._volumeRestartTimeoutId = null;
+                  if (this._isPlaying) this._startAudioStream();
+                  return GLib.SOURCE_REMOVE;
+                }
+              );
             }
           }
@@ -517,7 +527,10 @@
         'autoaudiosink',
       ];

-      this._subprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
+      this._subprocess = Gio.Subprocess.new(
+        argv,
+        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
+      );
@@ -654,6 +667,11 @@
   disable() {
+    if (this._volumeRestartTimeoutId) {
+      GLib.Source.remove(this._volumeRestartTimeoutId);
+      this._volumeRestartTimeoutId = null;
+    }
+
     this._stopAudioStream();
```

---

#### `[HIGH-02]` Async `login1` D-Bus Proxy Creation Race Leaks Orphaned System-Bus Signal Listeners Across `disable()`/`enable()` Cycles

- **Location:** `extension.js:601-643`, `extension.js:669-684`
- **Verbatim Evidence:**

```js
// extension.js:603-622
      this._proxyCreationCancellable = new Gio.Cancellable();
      Gio.DBusProxy.new_for_bus(
        Gio.BusType.SYSTEM,
        Gio.DBusProxyFlags.NONE,
        null,
        'org.freedesktop.login1',
        '/org/freedesktop/login1',
        'org.freedesktop.login1.Manager',
        this._proxyCreationCancellable,
        (_source, result) => {
          try {
            const proxy = Gio.DBusProxy.new_for_bus_finish(result);

            // Guard: extension may have been disabled during async proxy construction
            if (!this._settings) return;

            this._loginProxy = proxy;
            this._prepareForSleepId = this._loginProxy.connect(
              'g-signal',
```

- **Mechanism & Impact:** `_setupPowerManagerListener()` checks `if (!this._settings) return;` (`extension.js:617`) instead of checking whether the specific `Gio.Cancellable` created for that invocation was cancelled. If `Gio.DBusProxy.new_for_bus` completes in GIO's task queue just before `disable()` calls `this._proxyCreationCancellable.cancel()`, and `enable()` runs again immediately (e.g., rapid screen lock/unlock or CLI toggle), `this._settings` is non-null again when Callback #1 dispatches. Callback #1 assigns `this._loginProxy = proxy1` and connects `'g-signal'`; Callback #2 then overwrites `this._loginProxy = proxy2` and `this._prepareForSleepId` **without disconnecting `proxy1`**. `proxy1` remains permanently leaked in `gnome-shell` across all subsequent `disable()` calls and lock-screen transitions (see Section 2.5 Chain B).
- **Remediation:** Capture a per-invocation `const cancellable = new Gio.Cancellable();` in closure scope, verify `cancellable.is_cancelled()` and `this._proxyCreationCancellable !== cancellable`, disconnect any preexisting `this._loginProxy` defensively, and ignore `Gio.IOErrorEnum.CANCELLED`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -600,7 +600,8 @@
    */
   _setupPowerManagerListener() {
     try {
-      this._proxyCreationCancellable = new Gio.Cancellable();
+      const cancellable = new Gio.Cancellable();
+      this._proxyCreationCancellable = cancellable;
       Gio.DBusProxy.new_for_bus(
         Gio.BusType.SYSTEM,
-        Gio.DBusProxyFlags.NONE,
+        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES |
+          Gio.DBusProxyFlags.DO_NOT_AUTO_START,
         null,
         'org.freedesktop.login1',
         '/org/freedesktop/login1',
         'org.freedesktop.login1.Manager',
-        this._proxyCreationCancellable,
+        cancellable,
         (_source, result) => {
           try {
             const proxy = Gio.DBusProxy.new_for_bus_finish(result);

-            // Guard: extension may have been disabled during async proxy construction
-            if (!this._settings) return;
+            if (
+              cancellable.is_cancelled() ||
+              this._proxyCreationCancellable !== cancellable ||
+              !this._settings
+            ) {
+              return;
+            }

             this._loginProxy = proxy;
@@ -635,6 +643,9 @@
             );
           } catch (e) {
+            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
+              return;
+            }
             console.warn(
               `[GenerativeNoise] Could not bind to login1 power manager: ${e.message}`
             );
```

---

#### `[HIGH-03]` Unchecked `proc.get_exit_status()` on Signal-Terminated Child Triggers `GLib-GIO-CRITICAL` (`WIFEXITED` Assertion Failure)

- **Location:** `extension.js:532-546`
- **Verbatim Evidence:**

```js
const activeSubprocess = this._subprocess;
activeSubprocess.wait_async(null, (proc, result) => {
  try {
    proc.wait_finish(result);
  } catch {
    // Subprocess was already reaped or the wait was cancelled
  }

  // Only update UI state if this subprocess is still the active one;
  // a newer stream may have already replaced it during profile switching
  if (this._subprocess === activeSubprocess) {
    this._subprocess = null;
    this._onProcessExited(proc.get_exit_status());
  }
});
```

- **Mechanism & Impact:** In GIO (`g_subprocess_get_exit_status`), calling `proc.get_exit_status()` asserts `g_return_val_if_fail(WIFEXITED(subprocess->status), 1)`. Whenever `gst-launch-1.0` terminates due to an unhandled signal (`SIGKILL`, `SIGSEGV`, `SIGABRT`, OOM killer, or external `kill -9`), `proc.get_if_exited()` is `false` and `proc.get_if_signaled()` is `true`. Calling `proc.get_exit_status()` unconditionally emits `GLib-GIO-CRITICAL **: g_subprocess_get_exit_status: assertion 'WIFEXITED (status)' failed` inside `gnome-shell`—crashing the entire GNOME Shell session if `G_DEBUG=fatal-criticals` is active—and also executes even if `wait_finish(result)` threw due to cancellation.
- **Remediation:** Return early on `CANCELLED` inside `catch`, and check `proc.get_if_exited()` before calling `proc.get_exit_status()`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -530,19 +530,27 @@
       const activeSubprocess = this._subprocess;
-      activeSubprocess.wait_async(null, (proc, result) => {
+      const waitCancellable = new Gio.Cancellable();
+      this._waitCancellable = waitCancellable;
+      activeSubprocess.wait_async(waitCancellable, (proc, result) => {
         try {
           proc.wait_finish(result);
-        } catch {
-          // Subprocess was already reaped or the wait was cancelled
+        } catch (e) {
+          if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
+            return;
+          }
         }

         // Only update UI state if this subprocess is still the active one;
         // a newer stream may have already replaced it during profile switching
         if (this._subprocess === activeSubprocess) {
           this._subprocess = null;
-          this._onProcessExited(proc.get_exit_status());
+          const exitDesc = proc.get_if_exited()
+            ? `code ${proc.get_exit_status()}`
+            : `signal ${proc.get_if_signaled() ? proc.get_term_sig() : 'unknown'}`;
+          this._onProcessExited(exitDesc);
         }
       });
```

---

#### `[HIGH-04]` Orphaned `gst-launch-1.0` Subprocess Survives `disable()` and Screen Lock on Post-Spawn Error or Hung Audio Sink

- **Location:** `extension.js:520-555`, `extension.js:581-592`
- **Verbatim Evidence:**

```js
// extension.js:520-555
      this._subprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);

      this._isPlaying = true;
      this._indicator.updateIndicatorState(
        true,
        this._currentNoiseName,
        this._currentNoiseType
      );
      ...
    } catch (e) {
      console.error(`[GenerativeNoise] Stream execution failed: ${e.message}`);
      Main.notifyError(
        'GNOME Generative Noise',
        'Could not initialize procedural audio stream.'
      );
      this._isPlaying = false;
      this._subprocess = null;
    }
```

```js
// extension.js:581-592
  _stopAudioStream() {
    if (this._subprocess) {
      try {
        this._subprocess.send_signal(15); // SIGTERM
      } catch (e) {
        // Process may have already exited naturally before signal delivery
        console.debug(`[GenerativeNoise] Signal delivery note: ${e.message}`);
      }
      this._subprocess = null;
    }
    this._isPlaying = false;
  }
```

- **Mechanism & Impact:** Two distinct failure paths orphan live audio subprocesses:
  1. In `_startAudioStream()`, if `Gio.Subprocess.new()` (`extension.js:520`) succeeds and any subsequent line (`523-546`) throws (for example, `this._indicator` is `null` in a raced callback), `catch (e)` (`extension.js:554`) overwrites `this._subprocess = null` **without terminating the already-running child process**.
  2. In `_stopAudioStream()`, `gst-launch-1.0` catches `SIGTERM` (`15`) to perform an orderly GStreamer `GST_STATE_NULL` transition on `autoaudiosink`. If PipeWire/PulseAudio or a Bluetooth A2DP sink is stalled, `gst-launch-1.0` blocks indefinitely after catching `SIGTERM`, while line `589` has already discarded `this._subprocess = null` with no `force_exit()` (`SIGKILL`) fallback—violating `AGENTS.md` §4 ("Orphan Prevention") even across `disable()` and screen lock.
- **Remediation:** Guard `this._indicator` before spawning, call `this._stopAudioStream()` inside `catch (e)`, and escalate to `proc.force_exit()` if the process has not exited after a brief grace window (or immediately on `disable()` if needed):

```diff
--- a/extension.js
+++ b/extension.js
@@ -495,6 +495,8 @@
   _startAudioStream() {
     this._stopAudioStream();

+    if (!this._indicator) return;
+
     try {
       // Defense-in-depth: re-validate noise type against the canonical whitelist
@@ -548,10 +550,9 @@
       console.error(`[GenerativeNoise] Stream execution failed: ${e.message}`);
       Main.notifyError(
         'GNOME Generative Noise',
         'Could not initialize procedural audio stream.'
       );
-      this._isPlaying = false;
-      this._subprocess = null;
+      this._stopAudioStream(true);
     }
   }
@@ -580,15 +581,22 @@
-  _stopAudioStream() {
+  _stopAudioStream(forceImmediate = false) {
+    if (this._waitCancellable) {
+      this._waitCancellable.cancel();
+      this._waitCancellable = null;
+    }
     if (this._subprocess) {
+      const procToStop = this._subprocess;
+      this._subprocess = null;
       try {
-        this._subprocess.send_signal(15); // SIGTERM
+        if (forceImmediate) {
+          procToStop.force_exit();
+        } else {
+          procToStop.send_signal(15); // SIGTERM
+        }
       } catch (e) {
         // Process may have already exited naturally before signal delivery
         console.debug(`[GenerativeNoise] Signal delivery note: ${e.message}`);
       }
-      this._subprocess = null;
     }
     this._isPlaying = false;
   }
```

---

### MEDIUM

#### `[MEDIUM-01]` EGO Rejection Blocker: `tools/Makefile` Omits `stylesheet.css` From Bundle While Including 296 KB `assets/` & `gschemas.compiled` Bloat

- **Location:** `tools/Makefile:30`, `tools/Makefile:80-85`, `tools/Makefile:93-109`
- **Verbatim Evidence:**

```makefile
DIST_FILES := assets icons schemas src extension.js LICENSE metadata.json prefs.js README.md
```

- **Mechanism & Impact:**
  1. `stylesheet.css` is missing from `DIST_FILES` (`tools/Makefile:30`), so the distributable `.zip` (`dist/gnome-generative-noise@kyleabaker.github.com.zip`) ships **without `stylesheet.css`**, breaking `.popup-menu-item.active-profile` styling (`extension.js:248`) for all `.zip`/release/EGO users.
  2. `assets/` (four PNG screenshots totaling 296 KB—77.5% of the 382 KB archive), `README.md`, and `schemas/gschemas.compiled` are bundled into the `.zip`, while nonexistent `src` emits a build warning. `extensions.gnome.org` reviewers reject bundles containing screenshot directories and unnecessary build artifacts, and recommend `gnome-extensions pack` for GNOME 45+.
- **Remediation:** Replace manual `cp -r` + `zip -r` in `tools/Makefile` with `gnome-extensions pack`:

```diff
--- a/tools/Makefile
+++ b/tools/Makefile
@@ -27,7 +27,7 @@
 METADATA := metadata.json
 DIST_DIR := ./dist
 SCHEMAS_DIR := schemas
-DIST_FILES := assets icons schemas src extension.js LICENSE metadata.json prefs.js README.md
+SCHEMA_XML := $(SCHEMAS_DIR)/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml
@@ -50,7 +50,7 @@
 UUID = $(shell $(JQ) -r .uuid $(METADATA))
-ZIPNAME = $(UUID).zip
+ZIPNAME = $(UUID).shell-extension.zip
 ZIP_PATH = $(DIST_DIR)/$(ZIPNAME)
@@ -92,22 +92,16 @@
-build: lint schemas clean
-	@$(call log_info, Preparing dist folder...)
+zip: lint schemas clean
+	@$(call log_info, "Creating extension bundle via gnome-extensions pack...")
 	mkdir -p "$(DIST_DIR)"
-	@for path in $(DIST_FILES); do \
-		if [ -e "$$path" ]; then \
-			cp -r "$$path" "$(DIST_DIR)/$$path"; \
-			$(call log_info, Copied $$path to $(DIST_DIR)/$$path); \
-		else \
-			$(call log_warn, $$path does not exist, skipping.); \
-		fi \
-	done
-
-# Create zip package
-zip: build
-	@$(call log_info, "Creating zip package...")
-	(cd "$(DIST_DIR)" && $(ZIP) -r "$(ZIPNAME)" . >/dev/null)
+	$(GNOME_EXTENSIONS) pack . \
+		--force \
+		--extra-source=icons \
+		--extra-source=LICENSE \
+		--schema="$(SCHEMA_XML)" \
+		--out-dir="$(DIST_DIR)"
 	@$(call log_info, "Packaged as: $(ZIP_PATH)")
```

---

#### `[MEDIUM-02]` EGO Rejection Blocker: Prohibited `"GNOME"` Trademark in `metadata.json` `"name"` and Unverified Shell Version `"51"`

- **Location:** `metadata.json:3`, `metadata.json:5`
- **Verbatim Evidence:**

```json
  "name": "GNOME Generative Noise",
  "description": "Procedural ambient noise generator using GStreamer math synthesis. Supports multiple noise profiles with persistent settings, sleep/wake awareness, and process watchdogs.",
  "shell-version": ["45", "46", "47", "48", "49", "50", "51"],
```

- **Mechanism & Impact:**
  1. Official EGO review and GNOME trademark guidelines prohibit using `"GNOME"` in an extension's `"name"` field in `metadata.json` (`"Generative Noise"` should be used, matching `AGENTS.md:3` and `ARCHITECTURE.md:3`).
  2. `"shell-version"` declares `"51"` (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`). EGO rejects untested future GNOME Shell major versions, especially when an extension accesses private QuickSettings widget internals (`this.menu._headerIcon` at `extension.js:191-215`).
  3. `"version": 1` (`metadata.json:9`) conflicts with `"version": "1.0.0"` (`package.json:3`) and produces mismatched GitHub release titles in `.github/workflows/release.yaml:51` (`Release v1.0.1 (v1)`). EGO deprecates manual `"version"` in favor of optional `"version-name"`.
- **Remediation:**

```diff
--- a/metadata.json
+++ b/metadata.json
@@ -1,10 +1,10 @@
 {
   "uuid": "gnome-generative-noise@kyleabaker.github.com",
-  "name": "GNOME Generative Noise",
+  "name": "Generative Noise",
   "description": "Procedural ambient noise generator using GStreamer math synthesis. Supports multiple noise profiles with persistent settings, sleep/wake awareness, and process watchdogs.",
-  "shell-version": ["45", "46", "47", "48", "49", "50", "51"],
+  "shell-version": ["45", "46", "47", "48", "49", "50"],
   "settings-schema": "org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise",
   "gettext-domain": "gnome-generative-noise",
   "url": "https://github.com/kyleabaker/gnome-generative-noise",
-  "version": 1
+  "version-name": "1.0.0"
 }
```

---

#### `[MEDIUM-03]` `volumeRow.set_child(volumeScale)` Destroys `Adw.ActionRow` Title, Subtitle, and Accessibility Label

- **Location:** `prefs.js:174-199`
- **Verbatim Evidence:**

```js
    // Volume Adjustment Row
    const volumeRow = new Adw.ActionRow({
      title: _('Default Volume'),
      subtitle: _('Set initial sound intensity'),
    });
    ...
    volumeRow.set_child(volumeScale);
    audioGroup.add(volumeRow);
```

- **Mechanism & Impact:** `Adw.ActionRow` stores its entire internal header layout (`title`, `subtitle`, prefixes, and suffixes) as its `Gtk.ListBoxRow` `child` widget. Calling `volumeRow.set_child(volumeScale)` (`prefs.js:198`) replaces and destroys `Adw.ActionRow`'s internal header box, rendering a bare, unlabeled slider row (visibly confirmed in `assets/screenshot-04.png`) and stripping screen-reader (`Orca`) label associations, violating `AGENTS.md` §3 ("GNOME HIG Compliance" & "Accessibility").
- **Remediation:** Attach `volumeScale` via `volumeRow.add_suffix(volumeScale)` and set `activatable_widget`:

```diff
--- a/prefs.js
+++ b/prefs.js
@@ -185,6 +185,7 @@
         page_increment: 0.1,
       }),
       draw_value: true,
       hexpand: true,
+      width_request: 220,
       valign: Gtk.Align.CENTER,
     });

@@ -195,7 +196,8 @@
       'value',
       Gio.SettingsBindFlags.DEFAULT
     );
-    volumeRow.set_child(volumeScale);
+    volumeRow.add_suffix(volumeScale);
+    volumeRow.set_activatable_widget(volumeScale);
     audioGroup.add(volumeRow);
```

---

#### `[MEDIUM-04]` Sleep/Wake Auto-Resume (`_wasPlayingBeforeSleep`) Broken Under Screen Lock and Desynchronizes Panel UI

- **Location:** `extension.js:473-484`, `extension.js:620-635`, `extension.js:655-688`
- **Verbatim Evidence:**

```js
// extension.js:623-634
if (signalName === 'PrepareForSleep') {
  const isSleeping = parameters.get_child_value(0).get_boolean();
  if (isSleeping && this._isPlaying) {
    this._stopAudioStream();
    this._wasPlayingBeforeSleep = true;
  } else if (!isSleeping && this._wasPlayingBeforeSleep) {
    this._startAudioStream();
    this._wasPlayingBeforeSleep = false;
  }
}
```

```js
// extension.js:687
this._wasPlayingBeforeSleep = false;
```

- **Mechanism & Impact:**
  1. On standard GNOME configurations where suspending locks the screen, `ScreenShield` transitions `sessionMode` from `'user'` to `'unlock-dialog'`, invoking `disable()`. `disable()` stops audio, disconnects `_loginProxy`, and overwrites `this._wasPlayingBeforeSleep = false` (`extension.js:687`). Upon wake and unlock, `enable()` reinitializes `this._wasPlayingBeforeSleep = false` (`extension.js:360`), so playback **never** resumes after suspend when screen lock is enabled.
  2. When screen lock is disabled, `PrepareForSleep(true)` calls `this._stopAudioStream()` (`extension.js:628`) without calling `this._indicator.updateIndicatorState(false, ...)`. Because `_stopAudioStream()` nulls `this._subprocess` before `wait_async` fires, `_onProcessExited()` is skipped, leaving the top-bar icon visible and QuickToggle checked while audio is stopped if suspend is inhibited/aborted.
  3. Manual `_togglePlayback()` (`extension.js:473-484`) does not clear `this._wasPlayingBeforeSleep = false`, allowing a stale flag from an aborted suspend to unexpectedly start audio on a later `PrepareForSleep(false)` signal.
- **Remediation:** Update UI state inside `_stopAudioStream()` (or immediately after `this._stopAudioStream()` in `PrepareForSleep`), clear `this._wasPlayingBeforeSleep = false` on manual `_togglePlayback()`, and if cross-lock-screen resume is desired, persist a boolean `resume-after-unlock` state or document that auto-resume applies only to unlocked suspend cycles:

```diff
--- a/extension.js
+++ b/extension.js
@@ -471,6 +471,7 @@
    */
   _togglePlayback() {
+    this._wasPlayingBeforeSleep = false;
     if (!this._isPlaying) {
       this._startAudioStream();
     } else {
@@ -626,6 +627,11 @@
                   if (isSleeping && this._isPlaying) {
                     this._stopAudioStream();
+                    this._indicator?.updateIndicatorState(
+                      false,
+                      this._currentNoiseName,
+                      this._currentNoiseType
+                    );
                     this._wasPlayingBeforeSleep = true;
```

---

#### `[MEDIUM-05]` Synchronous Blocking Filesystem I/O on the GNOME Shell Main Thread and Unlock Notification Spam

- **Location:** `extension.js:337-343`, `extension.js:442-456` (also `prefs.js:250-255` in preferences process)
- **Verbatim Evidence:**

```js
// extension.js:337-343
if (!GLib.find_program_in_path('gst-launch-1.0')) {
  Main.notifyError(
    'GNOME Generative Noise Error',
    'GStreamer tool "gst-launch-1.0" is missing. Please install gstreamer1.0-tools.'
  );
  return;
}
```

```js
// extension.js:449-451
if (iconFile?.query_exists(null)) {
  return new Gio.FileIcon({ file: iconFile });
}
```

- **Mechanism & Impact:**
  1. `iconFile?.query_exists(null)` (`extension.js:449`) performs synchronous `stat()` I/O on the Mutter compositor main thread during `enable()` (every login and screen unlock) and on every `'icon-style'` `GSettings` change (`extension.js:423`). `Gio.FileIcon` already resolves lazily when rendered by St/GTK texture caches without requiring a synchronous `query_exists(null)` pre-check for bundled extension files.
  2. `GLib.find_program_in_path('gst-launch-1.0')` (`extension.js:337`) synchronously `stat()`s every `$PATH` entry on every screen unlock, and `Main.notifyError(...)` (`extension.js:338-341`) spams desktop error banners on every unlock if GStreamer tools are absent (an EGO review anti-pattern—dependency errors should surface only when the user actively clicks the toggle to play audio).
- **Remediation:** Remove synchronous `GLib.find_program_in_path` / `Main.notifyError` from `enable()` (handle missing binary on demand in `_startAudioStream()`'s `try/catch`), and construct `new Gio.FileIcon({ file: iconFile })` directly without `query_exists(null)`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -333,14 +333,6 @@
    * binds event listeners, and registers the Quick Settings indicator.
    */
   enable() {
-    // Ensure core GStreamer command-line audio utility is available
-    if (!GLib.find_program_in_path('gst-launch-1.0')) {
-      Main.notifyError(
-        'GNOME Generative Noise Error',
-        'GStreamer tool "gst-launch-1.0" is missing. Please install gstreamer1.0-tools.'
-      );
-      return;
-    }
-
     this._settings = this.getSettings();
@@ -442,16 +434,11 @@
   _resolveIcon(styleKey) {
     const filename = VALID_ICON_STYLES.has(styleKey)
       ? ICON_MAP[styleKey]
       : ICON_MAP['medium-sharp'];
     const iconFile = this.dir.resolve_relative_path(
       `icons/scalable/status/${filename}`
     );
-
-    if (iconFile?.query_exists(null)) {
-      return new Gio.FileIcon({ file: iconFile });
-    }
-    console.warn(
-      `[GenerativeNoise] Custom icon ${filename} not found, falling back to system icon.`
-    );
-    return Gio.icon_new_for_string('audio-volume-high-symbolic');
+    return iconFile
+      ? new Gio.FileIcon({ file: iconFile })
+      : Gio.icon_new_for_string('audio-volume-high-symbolic');
   }
```

---

#### `[MEDIUM-06]` Private GNOME Shell API Access (`this.menu._headerIcon`), Inverted Signal Disconnect Order, and Missing Mouse/Touch/a11y Guards

- **Location:** `extension.js:189-230`
- **Verbatim Evidence:**

```js
    _connectHeaderIcon() {
      this._disconnectHeaderIcon();
      if (this.menu._headerIcon) {
        this.menu._headerIcon.reactive = true;
        this.menu._headerIcon.track_hover = true;
        this._headerIconSignalId = this.menu._headerIcon.connect(
          'button-release-event',
          () => {
            this._extension._togglePlayback();
            return Clutter.EVENT_STOP;
          }
        );
      }
    }

    _disconnectHeaderIcon() {
      if (this._headerIconSignalId !== null && this.menu._headerIcon) {
        try {
          this.menu._headerIcon.disconnect(this._headerIconSignalId);
        } catch {
          // Header icon instance may have been recreated or destroyed
        }
        this._headerIconSignalId = null;
      }
    }

    updateIcon(gicon) {
      this.gicon = gicon;
      if (this.menu) {
        this.menu.setHeader(gicon, 'Generative Noise', 'Select Profile');
        // Re-apply interactivity since setHeader may recreate the icon instance
        this._connectHeaderIcon();
      }
    }
```

- **Mechanism & Impact:**
  1. `this.menu._headerIcon` (`extension.js:191-194, 209, 211`) reaches into a private underscore-prefixed property of GNOME Shell's `QuickToggleMenu`, risking breakage across GNOME Shell upgrades (`45`–`51`).
  2. In `updateIcon(gicon)`, `this.menu.setHeader(...)` (`extension.js:226`) runs **before** `this._disconnectHeaderIcon()` (`extension.js:228` -> `190`). If `setHeader` replaces `_headerIcon`, `disconnect(this._headerIconSignalId)` runs on the _new_ actor instance; in GLib/GJS, `g_signal_handler_disconnect` emits a C-level `GLib-GObject-CRITICAL` warning to journald rather than throwing a catchable JS Error, making the `try/catch` at `extension.js:210-214` ineffective.
  3. The `'button-release-event'` handler ignores `event.get_button()` (triggering playback on right-click, middle-click, or drag-release from elsewhere), ignores Wayland touchscreen `'touch-event'`s, lacks keyboard activation, and omits `accessible_name` (`AGENTS.md` §3 violation).
- **Remediation:** Store the exact connected actor reference `this._headerIconActor`, disconnect **before** calling `this.menu.setHeader(...)`, filter for primary button (`Clutter.BUTTON_PRIMARY`) and `Clutter.EventType.TOUCH_END`, and set `accessible_name`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -138,6 +138,7 @@
        */
       this._headerIconSignalId = null;
+      this._headerIconActor = null;
@@ -188,15 +189,23 @@
     _connectHeaderIcon() {
       this._disconnectHeaderIcon();
       if (this.menu._headerIcon) {
-        this.menu._headerIcon.reactive = true;
-        this.menu._headerIcon.track_hover = true;
-        this._headerIconSignalId = this.menu._headerIcon.connect(
+        const actor = this.menu._headerIcon;
+        actor.reactive = true;
+        actor.track_hover = true;
+        actor.accessible_name = 'Toggle Generative Noise Playback';
+        this._headerIconActor = actor;
+        this._headerIconSignalId = actor.connect(
           'button-release-event',
-          () => {
-            this._extension._togglePlayback();
+          (_actor, event) => {
+            if (event.get_button() !== Clutter.BUTTON_PRIMARY) {
+              return Clutter.EVENT_PROPAGATE;
+            }
+            this._extension?._togglePlayback();
             return Clutter.EVENT_STOP;
           }
         );
       }
     }

     _disconnectHeaderIcon() {
-      if (this._headerIconSignalId !== null && this.menu._headerIcon) {
-        try {
-          this.menu._headerIcon.disconnect(this._headerIconSignalId);
-        } catch {
-          // Header icon instance may have been recreated or destroyed
-        }
+      if (this._headerIconSignalId !== null && this._headerIconActor) {
+        this._headerIconActor.disconnect(this._headerIconSignalId);
         this._headerIconSignalId = null;
+        this._headerIconActor = null;
       }
     }

     updateIcon(gicon) {
       this.gicon = gicon;
       if (this.menu) {
+        this._disconnectHeaderIcon();
         this.menu.setHeader(gicon, 'Generative Noise', 'Select Profile');
-        // Re-apply interactivity since setHeader may recreate the icon instance
         this._connectHeaderIcon();
       }
     }
```

---

#### `[MEDIUM-07]` Undisconnected Widget Signal Connections and Unchecked `_extension`/`_settings` Dereferences During Teardown

- **Location:** `extension.js:143-145`, `extension.js:176-178`, `extension.js:196-198`, `extension.js:260-264`
- **Verbatim Evidence:**

```js
// extension.js:143-145
this.connect('clicked', () => {
  this._extension._togglePlayback();
});
```

```js
// extension.js:176-178
menuItem.connect('activate', () => {
  this._extension._settings.set_string('noise-type', profile.type);
});
```

```js
// extension.js:260-264
    destroy() {
      this._disconnectHeaderIcon();
      super.destroy();
      this._extension = null;
    }
```

- **Mechanism & Impact:** Directly violates `AGENTS.md` §4 ("Every signal connected via `.connect()` ... must have a corresponding `.disconnect()` call") and §1 ("Strict Null/Undefined Hygiene"):
  1. `this.connect('clicked', ...)` (`extension.js:143`) and all 10 `menuItem.connect('activate', ...)` connections (`extension.js:176`) are never disconnected (neither tracked IDs nor `connectObject(this)`).
  2. Their closures access `this._extension._togglePlayback()` and `this._extension._settings.set_string(...)` without optional chaining even though `disable()` nulls `this._settings = null` (`extension.js:666`) and `destroy()` nulls `this._extension = null` (`extension.js:263`).
- **Remediation:** Use GNOME Shell's `connectObject(..., this)` (which automatically disconnects when `this` is destroyed) and guard `this._extension?._settings`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -140,8 +140,12 @@
       // Connect main toggle click to playback switching workflow
-      this.connect('clicked', () => {
-        this._extension._togglePlayback();
-      });
+      this.connectObject(
+        'clicked',
+        () => {
+          this._extension?._togglePlayback();
+        },
+        this
+      );
@@ -173,8 +177,12 @@
         const menuItem = new PopupMenu.PopupMenuItem(profile.name);
         this._profileLabels[profile.type] = profile.name;

-        menuItem.connect('activate', () => {
-          this._extension._settings.set_string('noise-type', profile.type);
-        });
+        menuItem.connectObject(
+          'activate',
+          () => {
+            this._extension?._settings?.set_string('noise-type', profile.type);
+          },
+          this
+        );
```

---

#### `[MEDIUM-08]` Unqualified `'gst-launch-1.0'` Binary Execution via `$PATH` Search (TOCTOU & Sandbox Escape Vector)

- **Location:** `extension.js:337`, `extension.js:509-520`
- **Verbatim Evidence:**

```js
// extension.js:337
    if (!GLib.find_program_in_path('gst-launch-1.0')) {
```

```js
// extension.js:509-520
const argv = [
  'gst-launch-1.0',
  'audiotestsrc',
  `wave=${this._currentNoiseType}`,
  '!',
  'volume',
  `volume=${this._currentVolume.toFixed(4)}`,
  '!',
  'autoaudiosink',
];

this._subprocess = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
```

- **Mechanism & Impact:** `argv[0]` is passed as the bare filename `'gst-launch-1.0'`, causing `g_spawn_async` to search `gnome-shell`'s `$PATH` dynamically on every playback toggle, profile change, volume adjustment, and wake-from-sleep event. If a user-writable directory (e.g., `~/.local/bin`) precedes `/usr/bin` in `$PATH`, a confined Flatpak/Snap application with write access to that directory can plant a malicious `gst-launch-1.0` binary and execute arbitrary code in the unconfined `gnome-shell` process context.
- **Remediation:** Prefer trusted root-owned system binary paths (`/usr/bin/gst-launch-1.0`, `/bin/gst-launch-1.0`, `/run/current-system/sw/bin/gst-launch-1.0` for NixOS) via `Gio.SubprocessLauncher` with a sanitized `PATH`:

```diff
--- a/extension.js
+++ b/extension.js
@@ -507,7 +507,7 @@
       const argv = [
-        'gst-launch-1.0',
+        this._gstBinaryPath || '/usr/bin/gst-launch-1.0',
         'audiotestsrc',
```

_(In `enable()`, resolve against `['/usr/bin/gst-launch-1.0', '/run/current-system/sw/bin/gst-launch-1.0']` before falling back, or pass an explicit `Gio.SubprocessLauncher` with `launcher.setenv('PATH', '/usr/bin:/bin', true)`.)_

---

#### `[MEDIUM-09]` Unvalidated `GVariant` Signature and Over-Broad Proxy Flags on `org.freedesktop.login1.Manager`

- **Location:** `extension.js:604-626`
- **Verbatim Evidence:**

```js
      Gio.DBusProxy.new_for_bus(
        Gio.BusType.SYSTEM,
        Gio.DBusProxyFlags.NONE,
        null,
        'org.freedesktop.login1',
        '/org/freedesktop/login1',
        'org.freedesktop.login1.Manager',
        this._proxyCreationCancellable,
        (_source, result) => {
          ...
            this._prepareForSleepId = this._loginProxy.connect(
              'g-signal',
              (_proxy, _senderName, signalName, parameters) => {
                if (signalName === 'PrepareForSleep') {
                  const isSleeping = parameters
                    .get_child_value(0)
                    .get_boolean();
```

- **Mechanism & Impact:**
  1. `Gio.DBusProxyFlags.NONE` causes GIO to fetch all D-Bus properties of `org.freedesktop.login1.Manager` over the system bus and subscribe to `PropertiesChanged` signals on every `enable()`/unlock despite zero properties ever being read.
  2. Passing `null` for `g-interface-info` leaves `parameters` untyped; `parameters.get_child_value(0).get_boolean()` (`extension.js:624-626`) triggers a C-level `GLib-CRITICAL` assertion failure if `parameters` is null, empty `()`, or not `(b)`.
- **Remediation:** Combine `DO_NOT_LOAD_PROPERTIES | DO_NOT_AUTO_START` flags (shown in `[HIGH-02]`) with strict `GLib.VariantType` validation before unpacking:

```diff
--- a/extension.js
+++ b/extension.js
@@ -620,9 +620,12 @@
             this._prepareForSleepId = this._loginProxy.connect(
               'g-signal',
               (_proxy, _senderName, signalName, parameters) => {
-                if (signalName === 'PrepareForSleep') {
-                  const isSleeping = parameters
-                    .get_child_value(0)
-                    .get_boolean();
+                if (
+                  signalName === 'PrepareForSleep' &&
+                  parameters?.is_of_type(new GLib.VariantType('(b)'))
+                ) {
+                  const [isSleeping] = parameters.deepUnpack();
```

---

#### `[MEDIUM-10]` Unconstrained GSettings XML Schema (`noise-type`, `icon-style`, `volume`) and One-Way Desynchronized `Adw.ComboRow` Bindings

- **Location:** `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml:7-28`, `prefs.js:159-170`, `prefs.js:309-322`
- **Verbatim Evidence:**

```xml
<!-- schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml:7-28 -->
    <key name="noise-type" type="s">
      <default>'white-noise'</default>
      ...
    </key>
    <key name="icon-style" type="s">
      <default>'medium-sharp'</default>
      ...
    </key>
    <key name="volume" type="d">
      <default>0.7</default>
      ...
    </key>
```

```js
// prefs.js:159-163
const currentType = settings.get_string('noise-type');
const currentIndex = noiseProfiles.findIndex((p) => p.key === currentType);
if (currentIndex !== -1) {
  profileRow.set_selected(currentIndex);
}
```

```js
// prefs.js:309-315
const currentIconStyle = settings.get_string('icon-style');
const currentIconIndex = iconOptions.findIndex(
  (o) => o.key === currentIconStyle
);
if (currentIconIndex !== -1) {
  iconRow.set_selected(currentIconIndex);
}
```

- **Mechanism & Impact:**
  1. The XML schema enforces neither `<choices>` on `noise-type`/`icon-style` nor `<range min="0.0" max="1.0"/>` on `volume`, shifting the entire validation burden onto runtime JS.
  2. In `prefs.js:159-170` and `prefs.js:309-322`, `profileRow` and `iconRow` read `GSettings` only once on window open and never connect `settings.connect('changed::noise-type', ...)` or `settings.connect('changed::icon-style', ...)`. Switching profiles in the Quick Settings menu while Preferences is open leaves Preferences displaying stale selections. Furthermore, if `currentIndex === -1`, `Adw.ComboRow` visually displays item `0` (`white-noise` / `medium-sharp`) as selected while `GSettings` retains the invalid string, preventing the user from selecting item `0` (`notify::selected` will not fire when clicking an already-selected index `0`).
- **Remediation:** Add `<choices>` and `<range min="0.0" max="1.0"/>` to the schema XML, reset invalid keys to default when `currentIndex === -1`, and connect `settings.connect('changed::...', ...)` tied to widget lifecycle:

```diff
--- a/schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml
+++ b/schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml
@@ -5,6 +5,18 @@
     path="/org/gnome/shell/extensions/com/github/kyleabaker/gnome-generative-noise/"
   >
     <key name="noise-type" type="s">
+      <choices>
+        <choice value="white-noise"/>
+        <choice value="pink-noise"/>
+        <choice value="red-noise"/>
+        <choice value="blue-noise"/>
+        <choice value="gaussian-noise"/>
+        <choice value="sine"/>
+        <choice value="square"/>
+        <choice value="saw"/>
+        <choice value="triangle"/>
+        <choice value="ticks"/>
+      </choices>
       <default>'white-noise'</default>
@@ -12,6 +24,15 @@
     </key>
     <key name="icon-style" type="s">
+      <choices>
+        <choice value="medium-sharp"/>
+        <choice value="medium-wave"/>
+        <choice value="compact-sharp"/>
+        <choice value="compact-wave"/>
+        <choice value="solid-sharp"/>
+        <choice value="solid-centered"/>
+        <choice value="default"/>
+      </choices>
       <default>'medium-sharp'</default>
@@ -20,6 +41,7 @@
     </key>
     <key name="volume" type="d">
+      <range min="0.0" max="1.0"/>
       <default>0.7</default>
```

---

#### `[MEDIUM-11]` CI/CD Supply-Chain Weaknesses: Unpinned Action Tags, Unlocked `npm install` in Release Workflow, Missing `ci.yaml` Token Scope, and In-Place Source Formatting During Build

- **Location:** `.github/workflows/ci.yaml:1-41`, `.github/workflows/release.yaml:8-58`, `tools/Makefile:71-79`, `tools/Makefile:93`
- **Verbatim Evidence:**

```yaml
# .github/workflows/ci.yaml:13-35 (and duplicated in .github/workflows/release.yaml:15-37)
- name: Checkout Code
  uses: actions/checkout@v7

- name: Setup Node.js
  uses: actions/setup-node@v7
...
- name: Install NPM Dependencies
  run: npm install
...
- name: Build Extension
  run: make -f tools/Makefile
```

```yaml
# .github/workflows/release.yaml:46-48
- name: Create GitHub Release
  id: create_release
  uses: softprops/action-gh-release@v3
```

```makefile
# tools/Makefile:71-79
format: check
	@$(call log_info, "Formatting code...")
	$(NPM) run format

lint: format
	@$(call log_info, "Running lint...")
	$(NPM) run lint
```

- **Mechanism & Impact:**
  1. Both workflows reference mutable major tags (`@v7`, `@v3`) rather than full 40-char commit SHAs (note also that `actions/checkout@v7`, `actions/setup-node@v7`, and `actions/upload-artifact@v7` should be verified against upstream GitHub Actions release tags `[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`). Third-party `softprops/action-gh-release@v3` runs with `permissions: contents: write`.
  2. `.github/workflows/ci.yaml` omits a top-level `permissions:` block (`contents: read`).
  3. Both workflows execute `npm install` instead of deterministic `npm ci`, allowing floating semver resolution (`^` ranges in `package.json:25-34`) during tagged release builds.
  4. `tools/Makefile:75` sets `lint: format` (`prettier --write`), causing `make -f tools/Makefile` to silently rewrite source files during CI/release builds instead of verifying clean formatting (`prettier --check`).
  5. `.github/workflows/release.yaml:41-44` writes unquoted `jq` outputs to `$GITHUB_OUTPUT` without single-line format validation.
- **Remediation:** Add `permissions: contents: read` to `ci.yaml`, replace `npm install` with `npm ci`, pin actions to immutable commit SHAs, decouple `lint` from `format` in `tools/Makefile` (use `prettier --check` for CI verification), and remove `package-lock.json` from `.gitignore:3`.

---

### LOW

#### `[LOW-01]` Prototype-Bearing Object Lookups and Missing Defense-in-Depth Validation in `_resolveIcon()`

- **Location:** `extension.js:23-31`, `extension.js:162`, `extension.js:169`, `extension.js:243-245`, `extension.js:442-456`
- **Verbatim Evidence:**

```js
  _resolveIcon(styleKey) {
    const filename =
      ICON_MAP[styleKey] || 'generative-noise-medium-sharp-symbolic.svg';
    const iconFile = this.dir.resolve_relative_path(
      `icons/scalable/status/${filename}`
    );
```

- **Mechanism & Impact:** `ICON_MAP` (`extension.js:23`), `this._menuItems` (`extension.js:162`), and `this._profileLabels` (`extension.js:169`) are standard `{}` objects inheriting `Object.prototype` properties (`toString`, `constructor`, `valueOf`). Unlike `_startAudioStream()` (`extension.js:498`), `_resolveIcon(styleKey)` does not check `VALID_ICON_STYLES.has(styleKey)` or `Object.hasOwn(ICON_MAP, styleKey)` before indexing `ICON_MAP[styleKey]`.
- **Remediation:** Convert `ICON_MAP`, `this._menuItems`, and `this._profileLabels` to `Map` instances (matching `NOISE_SHORT_NAMES` at `extension.js:110`) and enforce `ICON_MAP.get(styleKey) ?? ICON_MAP.get('medium-sharp')`.

---

#### `[LOW-02]` `!Number.isNaN()` Admits `±Infinity` Volume Values and `_startAudioStream()` Lacks Pre-Spawn Volume Guard

- **Location:** `extension.js:373-377`, `extension.js:412-415`, `extension.js:509-518`
- **Verbatim Evidence:**

```js
// extension.js:373-377
const rawVolume = this._settings.get_double('volume');
this._currentVolume =
  typeof rawVolume === 'number' && !Number.isNaN(rawVolume)
    ? Math.max(0.0, Math.min(1.0, rawVolume))
    : 0.7;
```

```js
// extension.js:412-414
          const newVol = settings.get_double('volume');
          if (typeof newVol === 'number' && !Number.isNaN(newVol)) {
            this._currentVolume = Math.max(0.0, Math.min(1.0, newVol));
```

```js
// extension.js:515
        `volume=${this._currentVolume.toFixed(4)}`,
```

- **Mechanism & Impact:** `!Number.isNaN(Infinity)` is `true`, clamping `+Infinity` to `1.0` (100% digital full-scale output) rather than rejecting non-finite numbers to default `0.7`. Furthermore, `_startAudioStream()` re-validates `this._currentNoiseType` (`extension.js:498`) for defense-in-depth but omits a matching `Number.isFinite(this._currentVolume)` check before `this._currentVolume.toFixed(4)` (`extension.js:515`).
- **Remediation:** Replace `typeof x === 'number' && !Number.isNaN(x)` with `Number.isFinite(x)` at `extension.js:375` and `extension.js:413`, and validate `Number.isFinite(this._currentVolume)` inside `_startAudioStream()`.

---

#### `[LOW-03]` Unlocalized UI Strings in `extension.js` Despite Declared `gettext-domain` and Manual Unicode Checkmarks Breaking Column Alignment & a11y

- **Location:** `extension.js:45-96`, `extension.js:129`, `extension.js:148-152`, `extension.js:226`, `extension.js:246-252`, `extension.js:338-341`, `extension.js:549-552`, `metadata.json:7`
- **Verbatim Evidence:**

```js
// extension.js:246-252
if (type === noiseType) {
  item.label.text = `✓  ${baseName}`;
  item.add_style_class_name('active-profile');
} else {
  item.label.text = baseName;
  item.remove_style_class_name('active-profile');
}
```

- **Mechanism & Impact:**
  1. `metadata.json:7` declares `"gettext-domain": "gnome-generative-noise"` and `prefs.js:15` uses `gettext as _`, but `extension.js` never imports `gettext as _` from `resource:///org/gnome/shell/extensions/extension.js`, leaving all Quick Settings strings untranslatable. Note also that `NOISE_PROFILES` (`extension.js:45-96`) is defined at module evaluation scope where `_()` cannot be called in GNOME Shell 45+; display labels must be translated inside `enable()` / widget construction.
  2. Prepending `` `✓  ${baseName}` `` onto `item.label.text` shifts the active menu item's text horizontally (visible in `assets/screenshot-02.png`) and causes Orca to announce `"check mark"` as literal text instead of using `PopupMenu.PopupBaseMenuItem`'s native `setOrnament(PopupMenu.Ornament.CHECK)` (`ATK_STATE_CHECKED`).
- **Remediation:** Import `gettext as _` in `extension.js`, resolve localized profile names at runtime, and replace manual string prefixing with `item.setOrnament(type === noiseType ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE)`.

---

#### `[LOW-04]` Missing Defensive Null Check on `Main.panel.statusArea.quickSettings`

- **Location:** `extension.js:382-383`
- **Verbatim Evidence:**

```js
this._indicator = new GenerativeNoiseIndicator(this);
Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
```

- **Mechanism & Impact:** Violates `AGENTS.md` §1 ("Strict Null/Undefined Hygiene: Always validate object existence ... defensively before runtime property access"). In modified shell sessions or when panel-replacement extensions alter `Main.panel.statusArea.quickSettings`, line `383` throws an unhandled `TypeError` after `this._indicator` and `this._settings` were already instantiated.
- **Remediation:** Guard `Main.panel?.statusArea?.quickSettings?.addExternalIndicator?.(this._indicator)`.

---

#### `[LOW-05]` Dead Legacy CSS Rules, Un-Namespaced CSS Class Selector, and Inconsistent Fallback Icons Across Processes

- **Location:** `stylesheet.css:5-47`, `extension.js:248`, `extension.js:251`, `extension.js:455`, `prefs.js:255`
- **Verbatim Evidence:**

```css
/* stylesheet.css:5-47 */
.split-button-container { ... }
.split-button-main { ... }
.split-main-content { ... }
.split-button-arrow { ... }

/* Active profile highlight in popup menu */
.popup-menu-item.active-profile {
  font-weight: bold;
}
```

```js
// extension.js:455
return Gio.icon_new_for_string('audio-volume-high-symbolic');
```

```js
// prefs.js:255
const gicon = iconFile?.query_exists(null)
  ? new Gio.FileIcon({ file: iconFile })
  : Gio.icon_new_for_string('weather-showers-symbolic');
```

- **Mechanism & Impact:** Lines `5-42` of `stylesheet.css` define four `.split-button-*` selectors referenced nowhere in the codebase, while `.active-profile` (`stylesheet.css:45`, `extension.js:248, 251`) uses a generic un-namespaced class name inside GNOME Shell's shared global `St.ThemeContext` stylesheet scope. Additionally, missing custom icon assets fall back to `'audio-volume-high-symbolic'` in `extension.js:455` but `'weather-showers-symbolic'` in `prefs.js:255`.
- **Remediation:** Remove lines `5-42` from `stylesheet.css`, prefix the active class as `.generative-noise-active-profile`, and standardize fallback icon names via a shared helper constant (`'audio-volume-high-symbolic'`).

---

#### `[LOW-06]` Shell Tooling, `eslint.config.js`, `.gitignore`, `package.json`, and `README.md` Hygiene Defects

- **Location:** `tools/setup-dev-symlink:1-5`, `tools/update:1-19`, `eslint.config.js:6-33`, `package.json:2, 4, 18, 32-34`, `.gitignore:3`, `README.md:117-121`
- **Verbatim Evidence:**

```bash
# tools/setup-dev-symlink:4-5
mkdir -p ~/.local/share/gnome-shell/extensions
ln -s "$PWD" ~/.local/share/gnome-shell/extensions/gnome-generative-noise@kyleabaker.github.com
```

```json
// package.json:2, 32-34
  "name": "GNOME Generative Noise",
...
  "dependencies": {
    "npm-check-updates": "^23.1.1"
  }
```

```js
// eslint.config.js:6-8 (missing ignores: ['dist/**'])
export default defineConfig([
  {
    files: ['**/*.js'],
```

```gitignore
# .gitignore:3
package-lock.json
```

- **Mechanism & Impact:**
  1. `tools/setup-dev-symlink:1-5` omits `set -euo pipefail`, uses `"$PWD"` (symlinks the wrong folder if invoked from `tools/`), and omits `ln -sfnT` (creates a nested symlink inside the target if the directory already exists).
  2. `tools/update:1-19` omits `set -euo pipefail`, calls redundant `npm update` + `npm upgrade`, and runs `ncu -u` across major versions unguarded.
  3. `package.json:2` uses uppercase characters and spaces in `"name"` (invalid npm package name), places build-time CLI tool `npm-check-updates` under `"dependencies"` instead of `"devDependencies"` (`package.json:32-34`), has stale `"description": "GNOME Generative Noise for white noise."` (`package.json:4`), and empty `"author": ""` (`package.json:18`).
  4. `eslint.config.js:6-33` lacks `{ ignores: ['dist/**', 'node_modules/**'] }`, causing `npm run lint` (`eslint .`) to redundantly lint built copies in `dist/`.
  5. `.gitignore:3` lists `package-lock.json` even though `package-lock.json` is committed in git and required by `cache: 'npm'` in `.github/workflows/ci.yaml:20` and `.github/workflows/release.yaml:22`.
  6. `README.md:117-121` downloads `extension.zip` into the current working directory without `curl -fsSL --proto '=https' --tlsv1.2` or `mktemp -d`.
- **Remediation:** Resolve repo root relative to `${BASH_SOURCE[0]}` with `ln -sfnT` in `tools/setup-dev-symlink`, add `{ ignores: ['dist/**'] }` to `eslint.config.js`, set `"name": "gnome-generative-noise"` + `"private": true` and move `npm-check-updates` to `devDependencies` in `package.json`, remove `package-lock.json` from `.gitignore`, and use `mktemp -d` + `curl -fsSL` in `README.md`.

---

#### `[LOW-07]` GObject-to-Closure Self-Capture Cycles in `prefs.js` and Conditional Reference Nulling in `disable()`

- **Location:** `prefs.js:165-170`, `prefs.js:317-322`, `extension.js:663-667`, `extension.js:676-684`
- **Verbatim Evidence:**

```js
// prefs.js:165-170 (identical self-capture on iconRow at prefs.js:317-322)
profileRow.connect('notify::selected', () => {
  const selectedItem = profileRow.get_selected_item();
  if (selectedItem) {
    settings.set_string('noise-type', selectedItem.key);
  }
});
```

```js
// extension.js:663-667, 676-684
    if (this._settings && this._settingsChangedId) {
      this._settings.disconnect(this._settingsChangedId);
      this._settingsChangedId = null;
      this._settings = null;
    }
...
    if (this._prepareForSleepId && this._loginProxy) {
      try {
        this._loginProxy.disconnect(this._prepareForSleepId);
      } catch {
        // Suppress errors during teardown if proxy was already invalidated
      }
      this._prepareForSleepId = null;
      this._loginProxy = null;
    }
```

- **Mechanism & Impact:**
  1. In `prefs.js:165-170` and `prefs.js:317-322`, arrow closures connected on `profileRow` and `iconRow` lexically capture `profileRow`/`iconRow` (`GObject -> GClosure -> JS lexical scope -> GObject`), creating cross-heap GJS toggle-reference cycles instead of reading the signal emitter argument `(row) => row.get_selected_item()`.
  2. In `extension.js:663-684`, `this._settings = null` and `this._loginProxy = null` are nested inside truthiness checks on `_settingsChangedId` and `_prepareForSleepId`; if initialization throws between object creation and `.connect()`, `disable()` leaves stale GObject references alive on the extension instance.
- **Remediation:** Replace `() => { const selectedItem = profileRow.get_selected_item(); ... }` with `(row) => { const selectedItem = row.get_selected_item(); ... }` at `prefs.js:165` and `prefs.js:317`, and move `this._settings = null` and `this._loginProxy = null` outside the conditional `disconnect()` blocks in `extension.js:663-684`.

---

## 5. GNOME Shell Best Practices & EGO Compliance

### 5.1 Lifecycle & Resource Cleanup Matrix (`enable()` / `disable()`)

| Resource / Hook                                       | Acquired At            | Cleaned Up At                                    | Audit Status                                                                                                                     |
| :---------------------------------------------------- | :--------------------- | :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `this._settings` (`Gio.Settings`)                     | `extension.js:345-347` | `extension.js:663-667` (`disconnect` + `= null`) | **Pass**                                                                                                                         |
| `this._settingsChangedId`                             | `extension.js:391`     | `extension.js:663-665`                           | **Pass**                                                                                                                         |
| `this._indicator` (`GenerativeNoiseIndicator`)        | `extension.js:382-383` | `extension.js:658-661` (`destroy()` + `= null`)  | **Pass** (`destroy()` also destroys `this.quickSettingsItems` at `extension.js:319`)                                             |
| `GenerativeNoiseToggle` `'clicked'` signal            | `extension.js:143-145` | _Not disconnected_                               | **Fail (`[MEDIUM-07]`)** — Use `connectObject(..., this)`                                                                        |
| `PopupMenuItem` `'activate'` signals (x10)            | `extension.js:176-178` | _Not disconnected_                               | **Fail (`[MEDIUM-07]`)** — Use `connectObject(..., this)`                                                                        |
| `this.menu._headerIcon` `'button-release-event'`      | `extension.js:194-200` | `extension.js:208-217, 261`                      | **Partial Fail (`[MEDIUM-06]`)** — Private property access; inverted disconnect order in `updateIcon()` (`extension.js:226-228`) |
| `this._subprocess` (`Gio.Subprocess`)                 | `extension.js:520`     | `extension.js:581-592, 656`                      | **Fail (`[HIGH-04]`)** — Orphaned on post-spawn error (`extension.js:547-555`) or hung audio sink                                |
| `activeSubprocess.wait_async(null, ...)`              | `extension.js:533`     | _Uncancelled (`null` cancellable)_               | **Fail (`[HIGH-03]`, `[MEDIUM-07]`)** — Pass tracked `Gio.Cancellable`                                                           |
| `this._proxyCreationCancellable`                      | `extension.js:603`     | `extension.js:671-674`                           | **Partial Fail (`[HIGH-02]`)** — Callback checks `!this._settings` instead of `cancellable.is_cancelled()`                       |
| `this._loginProxy` & `this._prepareForSleepId`        | `extension.js:619-620` | `extension.js:676-684`                           | **Fail (`[HIGH-02]`)** — Overwritten without disconnect during rapid `disable()`/`enable()` race                                 |
| Prototype Monkey-Patches / Keybindings / FileMonitors | _None_                 | _None_                                           | **Pass** — Zero monkey-patching of GNOME Shell prototypes                                                                        |

### 5.2 Process Isolation (`extension.js` vs `prefs.js`)

- **`extension.js:9-16` Imports:** `gi://GObject`, `gi://GLib`, `gi://Gio`, `gi://Clutter`, `resource:///org/gnome/shell/ui/main.js`, `resource:///org/gnome/shell/ui/quickSettings.js`, `resource:///org/gnome/shell/ui/popupMenu.js`, `resource:///org/gnome/shell/extensions/extension.js`. **Zero `Gtk`/`Adw`/`Gdk` imports.**
- **`prefs.js:9-16` Imports:** `gi://Adw`, `gi://Gio`, `gi://Gtk`, `gi://GObject`, `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`. **Zero `Clutter`/`St`/`Meta`/`Shell` imports.**
- **Verdict:** **Strict process isolation passes EGO requirements.**

### 5.3 Main Thread Health

- **Flagged Blocking Calls in `extension.js`:**
  1. `GLib.find_program_in_path('gst-launch-1.0')` (`extension.js:337`) — synchronous `$PATH` directory scan on `enable()`.
  2. `iconFile?.query_exists(null)` (`extension.js:449`) — synchronous filesystem `stat()` on `enable()` and `'icon-style'` updates.
  3. Unthrottled `Gio.Subprocess.new(argv, ...)` (`extension.js:520`) triggered continuously by `changed::volume` (`extension.js:411-418`) — synchronous `fork()`/`execve()` storm on the compositor thread.
- **Confirmed Non-Blocking:** `Gio.DBusProxy.new_for_bus` (`extension.js:604`) and `activeSubprocess.wait_async` (`extension.js:533`) properly use asynchronous GIO APIs.

### 5.4 ESM & Modern GJS Idioms

- Uses standard GNOME 45+ ESM `Extension` (`extension.js:330`) and `ExtensionPreferences` (`prefs.js:81`) base classes with zero constructor/init-time state allocation (**EGO compliant**).
- **Minor GObject Hygiene Note:** None of the four `GObject.registerClass` definitions (`extension.js:118`, `extension.js:272`, `prefs.js:22`, `prefs.js:55`) specify an explicit `GTypeName` (e.g., `GTypeName: 'GenerativeNoiseToggle'`). While GJS's ESM loader prefixes auto-generated GType names using module paths, explicit `GTypeName` metadata prevents collisions if modules are reloaded in custom test harnesses.
- **Redundant Schema ID Argument:** `extension.js:345-347` and `prefs.js:89-91` hardcode the schema ID string into `this.getSettings(...)`, whereas `this.getSettings()` with no arguments reads `"settings-schema"` from `metadata.json:6` automatically.

---

## 6. DRY Methodology, Maintainability & Architecture

### 6.1 Complete Inventory of Duplicated Logic & Magic Constants

1. **Duplicated Noise Profile Catalog (10 profiles):**
   - `extension.js:45-96` (`NOISE_PROFILES`: `name`, `shortName`, `type`)
   - `prefs.js:105-116` (`noiseProfiles`: `key`, `label`)
2. **Duplicated Icon Style Catalog (7 icon styles + SVG filenames):**
   - `extension.js:23-31` (`ICON_MAP`)
   - `prefs.js:210-246` (`iconOptions`)
3. **Duplicated Relative SVG Path Resolution & Existence Check:**
   - `extension.js:442-456` (`icons/scalable/status/${filename}` + `query_exists(null)` + `Gio.FileIcon`)
   - `prefs.js:250-255` (`icons/scalable/status/${opt.filename}` + `query_exists(null)` + `Gio.FileIcon`)
4. **Duplicated 72-Character GSettings Schema Identifier:**
   - `metadata.json:6`
   - `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml:4`
   - `extension.js:346`
   - `prefs.js:90`
5. **Duplicated GSettings Sanitization & Clamping Logic:**
   - `noise-type`: `extension.js:367-370`, `extension.js:395-400`, `extension.js:498-502`
   - `volume` (`[0.0, 1.0]` clamp): `extension.js:373-377`, `extension.js:412-415`, `prefs.js:182-183`
   - `icon-style`: `extension.js:350-355`, `extension.js:420-427`
6. **Duplicated Submenu Header Constants:**
   - `extension.js:148-152` (`'Generative Noise'`, `'Select Profile'`)
   - `extension.js:226` (`'Generative Noise'`, `'Select Profile'`)
7. **Scattered `updateIndicatorState(false, ...)` Calls (Root Cause of `[MEDIUM-04]` UI Desync):**
   - `extension.js:384-388`, `extension.js:404-408`, `extension.js:478-482`, `extension.js:568-572` (and forgotten at `extension.js:628`!).
8. **Duplicated `Adw.ComboRow` + `Gio.ListStore` + `Gtk.SignalListItemFactory` + Selection Sync Boilerplate:**
   - `prefs.js:55-75` + `prefs.js:118-171` (Noise profile selector)
   - `prefs.js:22-49` + `prefs.js:248-323` (Icon style selector)
9. **Duplicated CI Workflow Setup Steps:**
   - `.github/workflows/ci.yaml:13-35`
   - `.github/workflows/release.yaml:15-37`
10. **Scattered Magic Literals:**
    - `'white-noise'` (`extension.js:370`, `schemas/...gschema.xml:8`), `'White Noise'` (`extension.js:466`), `'medium-sharp'` (`extension.js:353`, `schemas/...gschema.xml:15`), `0.7` / `0.0` / `1.0` / `4` (`extension.js:376-377, 414, 515`, `prefs.js:182-186`), `15` (`SIGTERM` at `extension.js:584`), `780, 620` (`prefs.js:87`).

### 6.2 Recommended Idiomatic GJS Architecture

1. **Extract Shared Pure Module `core/config.js` (Zero Shell/GTK Imports):**
   - Export frozen `NOISE_PROFILES`, `ICON_OPTIONS` (as `Map` / frozen arrays), `DEFAULT_NOISE_TYPE`, `DEFAULT_ICON_STYLE`, `DEFAULT_VOLUME`, `MIN_VOLUME`, `MAX_VOLUME`, `SIGTERM = 15`, and pure functions `sanitizeNoiseType()`, `sanitizeIconStyle()`, `sanitizeVolume()`, `resolveIconGIcon(extensionDir, styleKey)`, `buildGstArgv()`, and `parsePrepareForSleepVariant()`.
   - Safely imported by `extension.js`, `prefs.js`, and standalone `gjs -m` CI tests (`--extra-source=core` in `gnome-extensions pack`).
2. **Centralize UI State Synchronization in `extension.js`:**
   - Create a single `_syncIndicator()` helper reading `this._isPlaying`, `this._currentNoiseName`, and `this._currentNoiseType`, called directly at the end of `_startAudioStream()`, `_stopAudioStream()`, and `noise-type` updates so UI state can never drift from `_isPlaying`.
3. **Unify `Adw.ComboRow` Binding in `prefs.js`:**
   - Use a single `ChoiceOptionItem` GObject (with nullable `gicon` property) and a 25-line `bindStringComboRow(row, settings, key, options)` helper that handles initial lookup, invalid-key reset, `notify::selected`, and `settings.connect('changed::' + key)`.

---

## 7. Documentation & Maintainability Audit

### 7.1 `metadata.json` & GSettings Schema Gaps

- `metadata.json:3`: `"name": "GNOME Generative Noise"` violates EGO naming policy (remove `"GNOME"`).
- `metadata.json:5`: `"shell-version"` includes `"51"` (`[UNVERIFIED API CHANGE — CONFIRM AGAINST TARGET SHELL VERSION]`).
- `metadata.json:9`: `"version": 1` diverges from `package.json:3` (`"1.0.0"`).
- `schemas/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml:7-28`: Missing `<choices>` on `noise-type` (`7-13`) and `icon-style` (`14-21`), and missing `<range min="0.0" max="1.0"/>` on `volume` (`22-28`).

### 7.2 Code Documentation (JSDoc & Inline Comment Audit)

Per `AGENTS.md:10`, every class, method, and private helper must document parameters, return types, and `@private` visibility. Confirmed discrepancies:

- **Inaccurate Parameter Types & Stale Descriptions:**
  - `extension.js:221` (`GenerativeNoiseToggle.updateIcon`) & `extension.js:293` (`GenerativeNoiseIndicator.updateIcon`): `@param {Gio.FileIcon} gicon` is inaccurate because `_resolveIcon()` (`extension.js:455`) can return a `Gio.ThemedIcon` (`Gio.Icon`) via `Gio.icon_new_for_string()`. Should be `@param {Gio.Icon} gicon`.
  - `extension.js:561` (`_onProcessExited`): `@param {number} status - Raw waitpid exit status code.` is factually stale—`Gio.Subprocess.prototype.get_exit_status()` returns the decoded exit code (`WEXITSTATUS`), not a raw `waitpid` status mask (a leftover comment from an earlier `GLib.spawn_async` implementation).
- **Missing `@private` and `@returns` Annotations:**
  - `extension.js:120-123` (`GenerativeNoiseToggle._init`): missing `@private` and `@returns {void}`.
  - `extension.js:184-188` (`_connectHeaderIcon`), `204-207` (`_disconnectHeaderIcon`), `219-222` (`updateIcon`), `232-237` (`updateState`), `257-259` (`destroy`): all missing `@returns {void}`.
  - `extension.js:274-277` (`GenerativeNoiseIndicator._init`): missing `@private` and `@returns {void}`.
  - `extension.js:291-294` (`updateIcon`), `304-309` (`updateIndicatorState`), `315-317` (`destroy`): all missing `@returns {void}`.
  - `extension.js:331-334` (`enable`), `469-472` (`_togglePlayback`), `486-491` (`_startAudioStream`), `558-563` (`_onProcessExited`), `575-580` (`_stopAudioStream`), `594-600` (`_setupPowerManagerListener`), `651-654` (`disable`): all missing `@returns {void}`.
  - `prefs.js:18-49` (`IconOptionItem`), `prefs.js:51-75` (`NoiseProfileItem`): missing `@property` JSDoc tags for `key`, `label`, and `gicon`.
  - `prefs.js:82-85` (`fillPreferencesWindow`): missing `@returns {void}`.

### 7.3 Project Documentation (`README.md`, `ARCHITECTURE.md`, `AGENTS.md`)

- **Stale / Contradictory Rules in `AGENTS.md`:**
  - `AGENTS.md:17`: Prescribes `GLib.spawn_async`, whereas `extension.js:520` and `ARCHITECTURE.md:12, 70` use `Gio.Subprocess.new()`.
  - `AGENTS.md:25`: Prescribes `accessibility_label` on `St.Button` and `PanelMenu.Button`, whereas St/Clutter widgets use `accessible_name` (`accessibleName`) and the extension uses `QuickSettings.QuickMenuToggle` / `QuickSettings.SystemIndicator`.
  - `AGENTS.md:33`: Prescribes tracking background processes by PID and running `kill -15`, contradicting `extension.js:577-584` which uses `Gio.Subprocess.send_signal(15)` without PID tracking.
- **Broken Markdown Code Fences in `ARCHITECTURE.md`:**
  - `ARCHITECTURE.md:21-30` and `ARCHITECTURE.md:41-43` use single backticks (`` `text `` and `` `bash ``) instead of triple-backtick fenced blocks (` ```text ` and ` ```bash `), breaking Markdown rendering.
- **Incomplete Install & Dependency Instructions in `README.md`:**
  - `README.md:58`: Lists `sudo apt install gstreamer1.0-tools gstreamer1.0-plugins-good`, omitting **`gstreamer1.0-plugins-base`** (which provides both `audiotestsrc` and `volume`!) and omitting Fedora/Arch runtime package commands (which are provided only for build tools at `README.md:137-139`).
  - `README.md:71-76` ("Manual Installation"): Omits `icons/` from the list of required files to copy, causing manual installations to fail every custom icon lookup.
  - `README.md:85, 124, 158, 204`: Focuses on X11 `Alt+F2, r` without documenting nested Wayland testing (`dbus-run-session -- gnome-shell --nested --wayland` or `--devkit`).

### 7.4 Ready-to-Paste Documentation & JSDoc Snippets

#### Updated `AGENTS.md` (§2–§4 Excerpt)

```markdown
## 2. Security & Fuzzing Guidelines

- **No Shell String Evaluation:** Never use `GLib.spawn_command_line_async` or shell-evaluated strings. Always spawn external binaries via `Gio.Subprocess` (or `Gio.SubprocessLauncher`) using pinned absolute binary paths and explicit `argv` arrays.
- **Input Sanitization:** Enforce `<choices>` and `<range>` constraints in GSettings XML schemas and re-validate all values (`noise-type`, `icon-style`, `volume` via `Number.isFinite`) in JavaScript before constructing process arguments or file paths.

## 3. UI/UX & Accessibility (a11y) Standards

- **GNOME HIG Compliance:** Utilize standard Libadwaita widgets (`Adw.ComboRow`, `Adw.ActionRow.add_suffix`) in `prefs.js` and `QuickSettings` / `PopupMenu` widgets (`setOrnament`) in `extension.js`.
- **Accessibility Names:** All interactive Shell widgets must provide explicit `accessible_name` (`accessibleName`) properties, and `Adw.ActionRow` controls must bind `set_activatable_widget()` for Orca compatibility.

## 4. Lifecycle & Memory Management Rules

- **Signal Disconnection:** Every `.connect()` or `.connectObject()` on `GSettings`, `Gio.DBusProxy`, or Clutter/St widgets must be disconnected during `disable()` or widget `destroy()`.
- **Async Cancellation:** Every async GIO operation (`Gio.DBusProxy.new_for_bus`, `Gio.Subprocess.wait_async`) must pass a dedicated `Gio.Cancellable` cancelled in `disable()` and verify `cancellable.is_cancelled()` upon completion.
- **Orphan Prevention:** Active `Gio.Subprocess` instances must be terminated on `disable()` and inside post-spawn error paths without leaking untracked handles.
```

#### Updated JSDoc for `updateIcon`, `_onProcessExited`, and `prefs.js` Data Models

```js
/**
 * Updates icon instances across both the top panel indicator and quick toggle.
 * @param {Gio.Icon} gicon - The resolved file or themed icon instance to apply.
 * @returns {void}
 */
updateIcon(gicon) { ... }

/**
 * Handles asynchronous termination of the active GStreamer subprocess,
 * resetting playback state and synchronizing the Quick Settings UI.
 * @param {string} exitDescription - Human-readable exit code or termination signal summary.
 * @returns {void}
 * @private
 */
_onProcessExited(exitDescription) { ... }

/**
 * @class IconOptionItem
 * @extends GObject.Object
 * @property {string} key - Validated GSettings icon-style identifier.
 * @property {string} label - Localized display title for the preferences dropdown.
 * @property {Gio.Icon} gicon - Preview icon displayed in the Adw.ComboRow factory.
 */
```

---

## 8. Prioritized Remediation Roadmap

### Phase 1: Immediate Blockers (Fix Before Release / EGO Submission)

1. **Fix EGO Packaging & Missing Stylesheet (`[MEDIUM-01]`):** Migrate `tools/Makefile` (`tools/Makefile:30, 93-109`) to `gnome-extensions pack` so `stylesheet.css` is bundled and `assets/` (296 KB), `README.md`, and `schemas/gschemas.compiled` are excluded.
2. **Fix `metadata.json` EGO Blockers (`[MEDIUM-02]`):** Rename `"GNOME Generative Noise"` to `"Generative Noise"` (`metadata.json:3`), confirm or remove `"51"` from `"shell-version"` (`metadata.json:5`), and migrate `"version": 1` to `"version-name": "1.0.0"`.
3. **Fix Broken Volume Row UI & Accessibility (`[MEDIUM-03]`):** Replace `volumeRow.set_child(volumeScale)` with `volumeRow.add_suffix(volumeScale)` and `volumeRow.set_activatable_widget(volumeScale)` (`prefs.js:198`).
4. **Eliminate Subprocess Fork Storm (`[HIGH-01]`):** Debounce `changed::volume` restarts (`extension.js:411-418`) with a tracked `GLib.timeout_add` source removed in `disable()`, and pass `Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE` (`extension.js:520`).
5. **Fix `get_exit_status()` Critical Assertion & Subprocess Orphans (`[HIGH-03]`, `[HIGH-04]`):** Guard `proc.get_if_exited()` before `proc.get_exit_status()` (`extension.js:544`), pass a `Gio.Cancellable` to `wait_async` (`extension.js:533`), and call `this._stopAudioStream(true)` inside `_startAudioStream()`'s `catch` block (`extension.js:547-555`).
6. **Close Async `login1` D-Bus Race (`[HIGH-02]`):** Validate per-call `cancellable.is_cancelled()` in `_setupPowerManagerListener()` (`extension.js:617`) and ignore `Gio.IOErrorEnum.CANCELLED`.

### Phase 2: Hardening & Stability (Next Milestone)

1. **Harden GSettings Schema & Bidirectional Preferences Sync (`[MEDIUM-10]`, `[LOW-02]`):** Add `<choices>` and `<range min="0.0" max="1.0"/>` to `schemas/...gschema.xml:7-28`, replace `!Number.isNaN()` with `Number.isFinite()`, and synchronize `prefs.js` `Adw.ComboRow` widgets on external `changed::*` signals.
2. **Eliminate Synchronous Main-Thread I/O (`[MEDIUM-05]`):** Remove `GLib.find_program_in_path` / `Main.notifyError` from `enable()` (`extension.js:337-343`) and remove synchronous `iconFile?.query_exists(null)` (`extension.js:449`).
3. **Harden Binary Execution & D-Bus Signal Unpacking (`[MEDIUM-08]`, `[MEDIUM-09]`):** Pin trusted system paths for `gst-launch-1.0`, pass `DO_NOT_LOAD_PROPERTIES | DO_NOT_AUTO_START` to `Gio.DBusProxy.new_for_bus`, and verify `parameters?.is_of_type(new GLib.VariantType('(b)'))` (`extension.js:624-626`).
4. **Fix Signal Lifecycle, Header Icon Teardown & Sleep State Machine (`[MEDIUM-04]`, `[MEDIUM-06]`, `[MEDIUM-07]`, `[LOW-04]`):** Disconnect `_headerIcon` _before_ `setHeader()` (`extension.js:226-228`), filter primary mouse button, switch toggle/menu `.connect()` calls to `connectObject(..., this)` with null guards, centralize `_syncIndicator()`, and guard `Main.panel?.statusArea?.quickSettings`.
5. **Lock Down CI/CD Supply Chain (`[MEDIUM-11]`):** Pin GitHub Actions to commit SHAs, add `permissions: contents: read` to `ci.yaml`, switch `npm install` to `npm ci`, and separate `prettier --write` from `make build`.

### Phase 3: Refactoring, DRY & Documentation (Ongoing Hygiene)

1. **Extract Shared `core/config.js` & Add CI Fuzz/Property Suite (Sections 3.2 & 6.2):** Deduplicate profile/icon tables across `extension.js` and `prefs.js`, replace plain-object maps with `Map` (`[LOW-01]`), and run `gjs -m tests/fuzz-config.js` in `.github/workflows/ci.yaml`.
2. **Complete Localization & Native Menu Ornaments (`[LOW-03]`, `[LOW-05]`):** Wire `gettext` (`_()`) in `extension.js`, switch manual `✓` string prefixes to `PopupMenu.Ornament.CHECK`, and prune dead `.split-button-*` CSS from `stylesheet.css:5-42`.
3. **Update Documentation, Lifecycle Nulling & Developer Scripts (`[LOW-06]`, `[LOW-07]`, Section 7):** Update stale `AGENTS.md` rules, fix single-backtick code blocks in `ARCHITECTURE.md:21-30, 41-43`, add `gstreamer1.0-plugins-base` and `icons/` to `README.md`, eliminate `prefs.js` closure self-captures and conditional `disable()` nulling, and harden `tools/setup-dev-symlink`, `tools/update`, `eslint.config.js`, `package.json`, and `.gitignore`.
