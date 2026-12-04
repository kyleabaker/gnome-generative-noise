/**
 * @file prefs.js
 * @brief Preferences window for Generative Noise (Libadwaita)
 * @description Provides a native, HIG-compliant settings panel for configuring
 *              all procedural noise algorithms, output volume, and icon styles
 *              using unified Adw.ComboRow bindings with visual previews.
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';
import {
  ExtensionPreferences,
  gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {
  ICON_OPTIONS,
  MAX_VOLUME,
  MIN_VOLUME,
  NOISE_PROFILES,
  resolveIconGIcon,
} from './core/config.js';

/**
 * Default width in pixels for the preferences window.
 * @type {number}
 */
const PREFS_DEFAULT_WIDTH = 780;

/**
 * Default height in pixels for the preferences window.
 * @type {number}
 */
const PREFS_DEFAULT_HEIGHT = 620;

/**
 * Keyboard step increment for the volume slider adjustment.
 * @type {number}
 */
const VOLUME_STEP_INCREMENT = 0.05;

/**
 * Page increment for the volume slider adjustment.
 * @type {number}
 */
const VOLUME_PAGE_INCREMENT = 0.1;

/**
 * Requested width in pixels for the volume slider widget.
 * @type {number}
 */
const VOLUME_SCALE_WIDTH = 220;

/**
 * @class ChoiceOptionItem
 * @extends GObject.Object
 * @brief Unified GObject data model representing a selectable preferences option
 *        with an optional preview GIcon.
 * @property {string} key - Validated GSettings string identifier.
 * @property {string} label - Localized display title for the preferences dropdown.
 * @property {Gio.Icon|null} gicon - Optional preview icon displayed in the Adw.ComboRow factory.
 */
const ChoiceOptionItem = GObject.registerClass(
  {
    GTypeName: 'GenerativeNoiseChoiceOptionItem',
    Properties: {
      key: GObject.ParamSpec.string(
        'key',
        'Key',
        'Configuration key',
        GObject.ParamFlags.READWRITE | GObject.ParamFlags.CONSTRUCT_ONLY,
        ''
      ),
      label: GObject.ParamSpec.string(
        'label',
        'Label',
        'Display label',
        GObject.ParamFlags.READWRITE | GObject.ParamFlags.CONSTRUCT_ONLY,
        ''
      ),
      gicon: GObject.ParamSpec.object(
        'gicon',
        'GIcon',
        'Optional associated icon reference',
        GObject.ParamFlags.READWRITE | GObject.ParamFlags.CONSTRUCT_ONLY,
        Gio.Icon.$gtype
      ),
    },
  },
  class ChoiceOptionItem extends GObject.Object {}
);

/**
 * Creates a Gtk.SignalListItemFactory for ChoiceOptionItem models with optional icon previews.
 * @param {boolean} showIcon - Whether to render each item's gicon beside its label.
 * @returns {Gtk.SignalListItemFactory} Configured list item factory.
 * @private
 */
function createChoiceListFactory(showIcon) {
  const factory = new Gtk.SignalListItemFactory();

  factory.connect('setup', (_factory, listItem) => {
    if (showIcon) {
      const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 12,
        margin_start: 12,
        margin_end: 12,
        margin_top: 8,
        margin_bottom: 8,
      });
      const image = new Gtk.Image({
        pixel_size: 16,
        valign: Gtk.Align.CENTER,
      });
      const label = new Gtk.Label({
        xalign: 0.0,
        valign: Gtk.Align.CENTER,
        hexpand: true,
      });
      box.append(image);
      box.append(label);
      listItem.set_child(box);
    } else {
      const label = new Gtk.Label({
        xalign: 0.0,
        valign: Gtk.Align.CENTER,
        margin_start: 12,
        margin_end: 12,
        margin_top: 8,
        margin_bottom: 8,
      });
      listItem.set_child(label);
    }
  });

  factory.connect('bind', (_factory, listItem) => {
    const item = listItem.get_item();
    if (!item) return;

    if (showIcon) {
      const box = listItem.get_child();
      const image = box?.get_first_child();
      const label = image?.get_next_sibling();
      if (image && label) {
        image.set_from_gicon(item.gicon);
        label.set_text(item.label);
      }
    } else {
      const label = listItem.get_child();
      label?.set_text(item.label);
    }
  });

  return factory;
}

/**
 * Synchronizes an Adw.ComboRow bidirectionally with a string GSettings key.
 * Resets invalid stored values to schema defaults and returns the settings signal ID
 * so callers can disconnect cleanly on window close/destroy.
 * @param {Adw.ComboRow} row - Target ComboRow populated with ChoiceOptionItem models.
 * @param {Gio.Settings} settings - Extension GSettings instance.
 * @param {string} key - GSettings string key name.
 * @param {Array<{key: string}>} options - Ordered option list matching the ComboRow model.
 * @returns {number} Connected GSettings signal handler ID.
 * @private
 */
function bindStringComboRow(row, settings, key, options) {
  const syncFromSettings = () => {
    const currentValue = settings.get_string(key);
    const currentIndex = options.findIndex((opt) => opt.key === currentValue);
    if (currentIndex !== -1) {
      if (row.get_selected() !== currentIndex) {
        row.set_selected(currentIndex);
      }
    } else {
      settings.reset(key);
      const resetValue = settings.get_string(key);
      const resetIndex = options.findIndex((opt) => opt.key === resetValue);
      row.set_selected(resetIndex !== -1 ? resetIndex : 0);
    }
  };

  syncFromSettings();

  row.connect('notify::selected', (comboRow) => {
    const selectedItem = comboRow.get_selected_item();
    if (selectedItem && settings.get_string(key) !== selectedItem.key) {
      settings.set_string(key, selectedItem.key);
    }
  });

  return settings.connect(`changed::${key}`, () => {
    const updatedValue = settings.get_string(key);
    const updatedIndex = options.findIndex((opt) => opt.key === updatedValue);
    if (updatedIndex !== -1 && row.get_selected() !== updatedIndex) {
      row.set_selected(updatedIndex);
    }
  });
}

/**
 * @class GenerativeNoisePreferences
 * @brief Manages the preferences window UI and GSettings bindings for the extension.
 */
export default class GenerativeNoisePreferences extends ExtensionPreferences {
  /**
   * Constructs the preferences window UI hierarchy conforming to Libadwaita HIG.
   * @param {Adw.PreferencesWindow} window - The preference window instance.
   * @returns {void}
   */
  fillPreferencesWindow(window) {
    window.set_default_size(PREFS_DEFAULT_WIDTH, PREFS_DEFAULT_HEIGHT);

    const settings = this.getSettings();
    const page = new Adw.PreferencesPage();
    const settingsSignalIds = [];

    // Group 1: Audio & Playback Settings
    const audioGroup = new Adw.PreferencesGroup({
      title: _('Generative Noise Settings'),
      description: _(
        'Configure default procedural audio parameters and startup behavior.'
      ),
    });
    page.add(audioGroup);

    const noiseOptions = NOISE_PROFILES.map((profile) => ({
      key: profile.type,
      label: _(profile.name),
    }));

    const noiseStore = new Gio.ListStore({
      item_type: ChoiceOptionItem.$gtype,
    });
    noiseOptions.forEach((profile) => {
      noiseStore.append(
        new ChoiceOptionItem({
          key: profile.key,
          label: profile.label,
          gicon: null,
        })
      );
    });

    const noiseFactory = createChoiceListFactory(false);
    const profileRow = new Adw.ComboRow({
      title: _('Default Noise Profile'),
      subtitle: _('Select the startup algorithm spectrum'),
      model: noiseStore,
      factory: noiseFactory,
      list_factory: noiseFactory,
    });

    settingsSignalIds.push(
      bindStringComboRow(profileRow, settings, 'noise-type', noiseOptions)
    );
    audioGroup.add(profileRow);

    // Volume Adjustment Row
    const volumeRow = new Adw.ActionRow({
      title: _('Default Volume'),
      subtitle: _('Set initial sound intensity'),
    });

    const volumeScale = new Gtk.Scale({
      orientation: Gtk.Orientation.HORIZONTAL,
      adjustment: new Gtk.Adjustment({
        lower: MIN_VOLUME,
        upper: MAX_VOLUME,
        step_increment: VOLUME_STEP_INCREMENT,
        page_increment: VOLUME_PAGE_INCREMENT,
      }),
      draw_value: true,
      hexpand: true,
      width_request: VOLUME_SCALE_WIDTH,
      valign: Gtk.Align.CENTER,
    });

    settings.bind(
      'volume',
      volumeScale.adjustment,
      'value',
      Gio.SettingsBindFlags.DEFAULT
    );
    volumeRow.add_suffix(volumeScale);
    volumeRow.set_activatable_widget(volumeScale);
    audioGroup.add(volumeRow);

    // Group 2: Appearance & Icon Styling
    const appearanceGroup = new Adw.PreferencesGroup({
      title: _('Appearance'),
      description: _(
        'Customize the status panel and quick settings icon style.'
      ),
    });
    page.add(appearanceGroup);

    const iconOptions = ICON_OPTIONS.map((opt) => ({
      key: opt.key,
      label: _(opt.label),
      gicon: resolveIconGIcon(this.dir, opt.key),
    }));

    const iconStore = new Gio.ListStore({ item_type: ChoiceOptionItem.$gtype });
    iconOptions.forEach((opt) => {
      iconStore.append(
        new ChoiceOptionItem({
          key: opt.key,
          label: opt.label,
          gicon: opt.gicon,
        })
      );
    });

    const iconFactory = createChoiceListFactory(true);
    const iconRow = new Adw.ComboRow({
      title: _('Icon Style'),
      model: iconStore,
      factory: iconFactory,
      list_factory: iconFactory,
    });

    settingsSignalIds.push(
      bindStringComboRow(iconRow, settings, 'icon-style', iconOptions)
    );
    appearanceGroup.add(iconRow);

    const disconnectSettingsSignals = () => {
      while (settingsSignalIds.length > 0) {
        const signalId = settingsSignalIds.pop();
        if (signalId !== null && signalId !== undefined) {
          settings.disconnect(signalId);
        }
      }
    };

    window.connect('close-request', () => {
      disconnectSettingsSignals();
      return false;
    });
    window.connect('destroy', disconnectSettingsSignals);

    window.add(page);
  }
}
