# Agent & Developer Guidelines: GNOME Generative Noise

This document defines the coding standards, security requirements, architectural guidelines, and contribution rules for maintaining and extending the **Generative Noise** GNOME Shell extension.

---

## 1. Code Standards & JavaScript (GJS) Best Practices

- **ES Modules (ESM):** All runtime scripts (`extension.js`, `prefs.js`, and all modules under `src/` — `src/core/config.js`, `src/audio/streamManager.js`, `src/settings/data.js`, `src/system/powerMonitor.js`, `src/ui/indicator.js`, `src/utils/logger.js`) must be written using standard ECMAScript modules compatible with modern GNOME Shell (45+). Keep GNOME Shell UI imports confined to `extension.js` and `src/ui/` so `prefs.js` and pure-GIO modules stay strictly isolated.
- **JSDoc Documentation:** Every class, method, and private helper function must be documented using clear JSDoc comments detailing parameters, return types, and visibility (`@private`).
- **Strict Null/Undefined Hygiene:** Always validate object existence and schema defaults defensively before runtime property access.

---

## 2. Security & Fuzzing Guidelines

- **No Shell String Evaluation:** Never use `GLib.spawn_command_line_async` or shell-evaluated strings. Always spawn external binaries via `Gio.Subprocess` (or `Gio.SubprocessLauncher`) using pinned absolute binary paths and explicit `argv` arrays.
- **Input Sanitization:** Enforce `<choices>` and `<range>` constraints in GSettings XML schemas and re-validate all values (`noise-type`, `icon-style`, `volume` via `Number.isFinite`) in JavaScript (`src/core/config.js` and `src/settings/data.js`) before constructing process arguments or file paths.
- **Sanitized Conditional Logging:** Route runtime and preferences diagnostics through `src/utils/logger.js`, gated by the `enable-logging` GSettings key, so logs remain silent by default and strip ASCII/C1 control characters (capped to 256 chars) when enabled.
- **Automated Boundary Verification:** Maintain and run the standalone GJS property and fuzz suite (`gjs -m tests/fuzz-config.js`) whenever modifying configuration catalogs, sanitization helpers, argument construction, or D-Bus `GVariant` decoders.

---

## 3. UI/UX & Accessibility (a11y) Standards

- **GNOME HIG Compliance:** Utilize standard Libadwaita widgets (`Adw.ComboRow`, `Adw.SwitchRow`, `Adw.ActionRow.add_suffix`) in `prefs.js` and `QuickSettings` / `PopupMenu` widgets (`setOrnament`) in `src/ui/indicator.js`.
- **Accessibility Names:** All interactive Shell widgets must provide explicit `accessible_name` (`accessibleName`) properties, and `Adw.ActionRow` controls must bind `set_activatable_widget()` for Orca compatibility.

---

## 4. Lifecycle & Memory Management Rules

- **Signal Disconnection:** Every `.connect()` or `.connectObject()` on `GSettings`, `Gio.DBusProxy`, or Clutter/St widgets must be disconnected during `disable()` or widget `destroy()`.
- **Async Cancellation:** Every async GIO operation (`Gio.DBusProxy.new_for_bus`, `Gio.Subprocess.wait_async`) must pass a dedicated `Gio.Cancellable` cancelled in `disable()` and verify `cancellable.is_cancelled()` upon completion.
- **Resource Destruction:** Menu hierarchies, panel indicators, and custom layout boxes must be explicitly destroyed (`.destroy()`) on disable to prevent memory leaks in the GNOME Shell process.
- **Orphan Prevention:** Active `Gio.Subprocess` instances must be terminated on `disable()` and inside post-spawn error paths without leaking untracked handles.
