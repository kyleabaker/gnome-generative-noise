# Agent & Developer Guidelines: GNOME Generative Noise

This document defines the coding standards, DRY methodology, security requirements, UI/accessibility rules, lifecycle discipline, and tooling standards for maintaining and extending the **Generative Noise** GNOME Shell extension.

---

## 1. Code Standards & JavaScript (GJS) Best Practices

- **ES Modules & Process Isolation:** Write all runtime scripts (`extension.js`, `prefs.js`, and modules under `src/`) as standard ECMAScript modules for GNOME Shell 45+. Strictly maintain three import layers:
  - **Runtime Shell UI (`extension.js`, `src/ui/`):** May import `Clutter`, `GObject`, and `resource:///org/gnome/shell/...`; must never import `Gtk`, `Adw`, or `Gdk`.
  - **Preferences UI (`prefs.js`):** May import `Gtk`, `Adw`, `Gio`, `GObject`, and `...extensions/prefs.js`; must never import `Clutter`, `St`, `Meta`, `Shell`, or Shell runtime modules.
  - **Shared Pure Core & Services (`src/core/`, `src/audio/`, `src/settings/`, `src/system/`, `src/utils/`):** Must depend only on pure JavaScript, `gi://GLib`, and `gi://Gio` so they run cleanly inside both processes and under headless `gjs -m`.
- **Zero Init-Time Allocation:** Do not allocate runtime state, signals, timers, or I/O handles at module scope or inside `Extension` / `ExtensionPreferences` constructors. Perform setup inside `enable()` or `fillPreferencesWindow()`.
- **Explicit `GTypeName` Registration:** Specify an explicit, extension-scoped `GTypeName` (for example, `GenerativeNoiseToggle`, `GenerativeNoiseIndicator`, `GenerativeNoiseChoiceOptionItem`) on every `GObject.registerClass()` definition to prevent GType collisions across module reloads or test harnesses.
- **Prototype-Safe Collections:** Use `Map` and `Set` instead of plain `{}` objects for dynamic key lookups (`ICON_MAP`, `NOISE_SHORT_NAMES`, `VALID_ICON_STYLES`, `VALID_NOISE_TYPES`, `_menuItems`) to avoid `Object.prototype` property collisions (`__proto__`, `constructor`, `toString`, `valueOf`, `hasOwnProperty`).
- **Avoid GObject Closure Self-Capture:** Inside GObject signal callbacks, read the emitter argument passed by GJS (e.g., `row.connect('notify::selected', (comboRow) => comboRow.get_selected_item())`) rather than lexically capturing the outer widget variable, preventing cross-heap toggle-reference cycles.
- **Complete & Accurate JSDoc:** Document every class, method, private helper, and GObject model property (`@property`) with clear parameter types, `@returns` (including `@returns {void}` for void functions), and `@private` visibility. Use accurate base interface types (e.g., `@param {Gio.Icon}` when either `Gio.FileIcon` or `Gio.ThemedIcon` may be passed) and update JSDoc comments whenever signatures or semantics change.
- **Strict Null/Undefined Hygiene:** Validate object existence, optional callbacks, and schema defaults defensively before property access — including GNOME Shell globals (`Main.panel?.statusArea?.quickSettings?.addExternalIndicator`) and references cleared during teardown.
- **Runtime Localization & Plain-Text Setters:** Store shared display labels untranslated in module-scope constants and apply `gettext` (`_()`) at runtime inside `enable()`, widget constructors, or `fillPreferencesWindow()` (top-level module evaluation cannot invoke extension `gettext` in GNOME Shell 45+). Assign dynamic UI text via plain-text properties/setters (`title`, `set_text()`) rather than Pango markup.
- **Avoid Private Shell Internals & Monkey-Patching:** Prefer public GNOME Shell APIs over underscore-prefixed internals and never monkey-patch GNOME Shell prototypes. When an internal actor must be hooked (e.g., `this.menu?._headerIcon`), guard its existence defensively, store the exact connected actor reference, and disconnect signals _before_ invoking methods (such as `menu.setHeader()`) that may recreate it.
- **Non-Blocking Main Thread & Debouncing:** Never perform synchronous `$PATH` scans (`GLib.find_program_in_path`) or filesystem `stat()` checks (`query_exists(null)`) during `enable()` or on reactive settings callbacks. Resolve bundled icons lazily via `Gio.FileIcon`, perform external binary checks on demand when playback is requested, use asynchronous GIO APIs (`Gio.DBusProxy.new_for_bus`, `Gio.Subprocess.wait_async`), and debounce high-frequency settings changes (such as volume slider updates) with a tracked `GLib.timeout_add` source.

---

## 2. DRY Methodology & Maintainability

- **Single Source of Truth for Catalogs:** Define canonical catalogs (`NOISE_PROFILES`, `ICON_OPTIONS`), defaults, and bounds once in `src/core/config.js` as deeply frozen structures (`Object.freeze`). Derive secondary lists and metadata (such as `NOISE_TYPE_OPTIONS`, `ICON_STYLE_OPTIONS`, `DEFAULT_SETTINGS`, and `SETTING_RANGES` in `src/settings/data.js`) programmatically rather than duplicating tables across `extension.js`, `prefs.js`, or tests.
- **Eliminate Magic Literals:** Extract repeated keys, labels, numeric bounds, debounce intervals, POSIX signal numbers, widget dimensions, CSS classes, and fallback icon names into named constants (`SETTING_KEYS`, `VOLUME_RESTART_DEBOUNCE_MS`, `SIGTERM`, `FALLBACK_ICON_NAME`, `MENU_HEADER_TITLE`, `PREFS_DEFAULT_WIDTH`, etc.).
- **Zero-Argument Schema Loading:** Call `this.getSettings()` with no arguments in `extension.js` and `prefs.js` so the schema ID is defined once in `metadata.json` (`"settings-schema"`).
- **Shared Sanitization & Settings Accessors:** Route GSettings reads and writes through `createSettingsData(settings)` (`src/settings/data.js`) and reuse pure helpers in `src/core/config.js` (`sanitizeNoiseType`, `sanitizeIconStyle`, `sanitizeVolume`, `resolveIconGIcon`, `buildGstArgv`, `parsePrepareForSleepVariant`) across runtime, preferences, and tests instead of repeating validation logic.
- **Centralized UI State Synchronization:** Update indicator and toggle presentation through a single coordinator helper (`_syncIndicator()` in `extension.js`) rather than scattering `updateIndicatorState(...)` calls across individual event handlers, keeping UI state consistent across start, stop, profile change, subprocess exit, and sleep/wake transitions.
- **Reusable Preferences Models & Bindings:** Reuse shared GObject models (`ChoiceOptionItem`), list factories (`createChoiceListFactory`), and bidirectional binding helpers (`bindStringComboRow`) for `Adw.ComboRow` controls in `prefs.js` so initial lookup, invalid-value reset (`settings.reset(key)`), `notify::selected`, and external `changed::<key>` updates stay consistent.
- **Small, Cohesive Modules:** Keep `extension.js` as a thin lifecycle coordinator delegating subprocess management (`src/audio/streamManager.js`), D-Bus power monitoring (`src/system/powerMonitor.js`), Quick Settings widgets (`src/ui/indicator.js`), settings access (`src/settings/data.js`), and logging (`src/utils/logger.js`) to focused modules with explicit callback contracts.

---

## 3. Security & Defensive Verification Guidelines

- **No Shell String Evaluation:** Never use `GLib.spawn_command_line_async`, `GLib.spawn_command_line_sync`, `eval()`, `new Function()`, or dynamic `import()`. Spawn external binaries via `Gio.SubprocessLauncher.spawnv()` using pinned trusted absolute binary paths (`TRUSTED_GST_PATHS`), a sanitized `PATH`, silenced stdio (`STDOUT_SILENCE | STDERR_SILENCE`), and explicit `argv` arrays.
- **Defense-in-Depth Input Sanitization:** Enforce `<choices>` and `<range>` constraints in the GSettings XML schema and re-validate all values in JavaScript before constructing process arguments or file paths:
  - Validate string keys against canonical `Set` whitelists (`VALID_NOISE_TYPES`, `VALID_ICON_STYLES`).
  - Validate floating-point numbers with `typeof x === 'number' && Number.isFinite(x)` (never `!Number.isNaN()` alone, which admits `±Infinity`), clamp to inclusive bounds, normalize `-0.0` to `+0.0`, and format CLI floats predictably (`toFixed(4)`).
  - Coerce boolean settings explicitly with `Boolean(...)`.
- **Typed D-Bus Signals & Minimal Proxy Flags:** Construct `Gio.DBusProxy` with `DO_NOT_LOAD_PROPERTIES | DO_NOT_AUTO_START` when only listening to signals, and validate incoming `GLib.Variant` tuples against an explicit `GLib.VariantType` (e.g., `'(b)'`) before calling `deepUnpack()`.
- **Safe Subprocess Exit Inspection:** Always check `proc.get_if_exited()` before calling `proc.get_exit_status()` (and `proc.get_if_signaled()` before `proc.get_term_sig()`) so signal-terminated children never trigger GLib `WIFEXITED` critical assertions.
- **Sanitized Conditional Logging:** Route runtime and preferences diagnostics through `src/utils/logger.js`, gated by the `enable-logging` GSettings key (silent by default), replacing ASCII/C1 control characters and capping sanitized payloads at 256 characters.
- **Automated Boundary Verification:** Maintain and run the standalone GJS property and boundary suite (`npm test` / `gjs -m tests/fuzz-config.js`) whenever modifying configuration catalogs, sanitization helpers, settings accessors, argument construction, logger behavior, D-Bus `GVariant` decoders, or lifecycle managers.

---

## 4. UI/UX, Styling & Accessibility (a11y) Standards

- **GNOME HIG & Native Widgets:** Use standard Libadwaita widgets (`Adw.ComboRow`, `Adw.SwitchRow`, `Adw.ActionRow.add_suffix`) in `prefs.js` — never call `set_child()` on `Adw.ActionRow`, which replaces its built-in title/subtitle header layout. In `src/ui/indicator.js`, use `QuickSettings` / `PopupMenu` widgets and native `setOrnament(PopupMenu.Ornament.CHECK | NONE)` instead of manual Unicode prefix characters so alignment and screen-reader state (`ATK_STATE_CHECKED`) remain intact.
- **Namespaced CSS & Clean Stylesheets:** Scope all custom classes in `stylesheet.css` with the `generative-noise-` prefix (e.g., `.generative-noise-active-profile`) because GNOME Shell shares a single global `St.ThemeContext`. Remove dead selectors immediately.
- **Accessibility, Pointer & Touch Handling:** Provide explicit `accessible_name` (`accessibleName`) properties on interactive Shell widgets, bind `set_activatable_widget()` on `Adw.ActionRow` controls for Orca compatibility, filter pointer handlers to `Clutter.BUTTON_PRIMARY`, and support Wayland touch gestures (`Clutter.EventType.TOUCH_END`).
- **Consistent Fallback Icons & On-Demand Notifications:** Share `FALLBACK_ICON_NAME` (`'audio-volume-high-symbolic'`) across both `extension.js` and `prefs.js`. Surface missing runtime dependency errors (`Main.notifyError`) only when the user initiates playback, never automatically during `enable()` or screen unlock.
- **Static Symbolic SVG Assets:** Keep bundled icons under `icons/scalable/status/` as pure static symbolic SVGs without embedded scripts, external references, or XML entity declarations.

---

## 5. Lifecycle & Memory Management Rules

- **Signal Disconnection:** Every `.connect()` or `.connectObject()` on `GSettings`, `Gio.DBusProxy`, or Clutter/St widgets must be disconnected during `disable()`, widget `destroy()`, or preferences window `close-request` / `destroy`. Disconnect actor handlers _before_ replacing or destroying the actor, and guard signal disconnection on invalidated D-Bus proxies.
- **Async Cancellation & Stale-Callback Guards:** Pass a dedicated per-invocation `Gio.Cancellable` to every async GIO call (`Gio.DBusProxy.new_for_bus`, `Gio.Subprocess.wait_async`), cancel it during `disable()`/`destroy()`, silently ignore `Gio.IOErrorEnum.CANCELLED`, and verify `!this._destroyed`, `!cancellable.is_cancelled()`, and handle identity (`this._subprocess === activeSubprocess`, `this._proxyCreationCancellable === cancellable`) before mutating state.
- **Timer Cleanup & Unconditional Nulling:** Remove all `GLib.timeout_add` sources via `GLib.Source.remove()` on teardown. Null out GObject and subsystem references (`_settings`, `_loginProxy`, `_indicator`, cached state fields) unconditionally outside `if (signalId)` disconnect blocks so partial initialization failures never leave dangling references. Make `destroy()` methods idempotent.
- **Resource Destruction & Orphan Prevention:** Explicitly destroy menu hierarchies, panel indicators, and subsystem managers during `disable()`. Terminate active `Gio.Subprocess` instances via `SIGTERM` (`send_signal(15)`) during normal stops and `SIGKILL` (`force_exit()`) during `disable()`, `destroy()`, or post-spawn error recovery.
- **Session Mode Scope:** Keep `"session-modes"` omitted in `metadata.json` (defaulting to `["user"]`) unless lock-screen functionality is explicitly required and reviewed, so UI and audio streams are torn down automatically on screen lock.

---

## 6. Tooling, Packaging & CI/CD Standards

- **EGO Metadata & Packaging:** Follow GNOME trademark guidelines in `metadata.json` (`"name": "Generative Noise"`), keep `"version-name"` aligned with `package.json`, and target verified GNOME Shell versions. Package distributables exclusively via `gnome-extensions pack` (`make -f tools/Makefile`), bundling only runtime files (`metadata.json`, `extension.js`, `prefs.js`, `stylesheet.css`, `src/`, `icons/`, `LICENSE`, schema XML) and excluding `assets/`, `tests/`, `tools/`, `node_modules/`, and `README.md`.
- **Decoupled Read-Only Verification:** Keep in-place formatting (`npm run format`) separate from read-only checks (`npm run format:check`, `npm run lint`, `npm test`, `make -f tools/Makefile`) so build and CI pipelines never rewrite source files.
- **Shell Script Hygiene:** Start helper scripts under `tools/` with `set -euo pipefail`, resolve the repository root relative to `${BASH_SOURCE[0]}`, avoid mutating unrelated working directories, and update symlinks atomically (`ln -sfnT`).
- **CI/CD Supply-Chain Hygiene:** In `.github/workflows/`, declare minimal `permissions:` (`contents: read` for CI, `contents: write` only for tag releases), keep `package-lock.json` tracked and install with deterministic `npm ci`, pin all GitHub Actions to immutable full commit SHAs with version comments, and validate metadata values before writing to `$GITHUB_OUTPUT`.
- **Pre-Commit Verification:** Run the repository checks before submitting changes:
  - `npm run format:check` — verify Prettier formatting across JS, XML, JSON, CSS, YAML, and Markdown.
  - `npm run lint` — run ESLint (`dist/` and `node_modules/` ignored).
  - `npm test` — run standalone `gjs -m tests/fuzz-config.js` property and boundary checks.
  - `make -f tools/Makefile` — run full lint, test, schema compilation, and `gnome-extensions pack` bundle check.
