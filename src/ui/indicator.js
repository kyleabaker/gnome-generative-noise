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
 * @file src/ui/indicator.js
 * @brief Quick Settings toggle and system tray indicator widgets.
 * @description GNOME Shell UI module (runtime only — never imported by `prefs.js`)
 *              providing the `QuickMenuToggle` submenu and top-panel status icon.
 */

import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {
  MENU_HEADER_SUBTITLE,
  MENU_HEADER_TITLE,
  NOISE_PROFILES,
} from '../core/config.js';
import { logger } from '../utils/logger.js';

/**
 * Namespaced CSS class applied to the active noise profile menu item.
 * @type {string}
 */
const ACTIVE_PROFILE_STYLE_CLASS = 'generative-noise-active-profile';

/**
 * @class GenerativeNoiseToggle
 * @brief Quick Settings menu toggle component representing the noise generator state.
 * @private
 */
const GenerativeNoiseToggle = GObject.registerClass(
  {
    GTypeName: 'GenerativeNoiseToggle',
  },
  class GenerativeNoiseToggle extends QuickSettings.QuickMenuToggle {
    /**
     * Initializes the quick menu toggle item, binds click events, and constructs the submenu.
     *
     * @param {object} options - Initial state and callback handlers.
     * @param {Gio.Icon} options.initialIcon - Initial icon instance for toggle and menu header.
     * @param {string} options.initialNoiseName - Localized abbreviated display name for active profile.
     * @param {() => void} [options.onToggle] - Callback invoked to toggle playback state.
     * @param {(profileType: string) => void} [options.onSelectProfile] - Callback invoked when a profile item is chosen.
     * @param {() => boolean} [options.isLoggingEnabled] - Returns whether verbose logging is enabled.
     * @param {(text: string) => string} [options.gettext] - Localization lookup function.
     * @returns {void}
     * @private
     */
    _init({
      initialIcon,
      initialNoiseName,
      onToggle,
      onSelectProfile,
      isLoggingEnabled,
      gettext,
    }) {
      const translate =
        typeof gettext === 'function' ? gettext : (text) => text;

      super._init({
        title: initialNoiseName,
        gicon: initialIcon,
        toggleMode: true,
        accessibleName: translate('Generative Noise'),
      });

      this._gettext = translate;
      this._onToggle = typeof onToggle === 'function' ? onToggle : null;
      this._onSelectProfile =
        typeof onSelectProfile === 'function' ? onSelectProfile : null;
      this._isLoggingEnabled =
        typeof isLoggingEnabled === 'function' ? isLoggingEnabled : () => false;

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
          this._onToggle?.();
        },
        this
      );

      // Build the native submenu header with current icon and localized branding
      this.menu.setHeader(
        initialIcon,
        translate(MENU_HEADER_TITLE),
        translate(MENU_HEADER_SUBTITLE)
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
        const menuItem = new PopupMenu.PopupMenuItem(translate(profile.name));

        menuItem.connectObject(
          'activate',
          () => {
            logger.debug(
              this._isLoggingEnabled(),
              `Menu item activated for profile "${profile.type}".`
            );
            this._onSelectProfile?.(profile.type);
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
     *
     * @returns {void}
     * @private
     */
    _connectHeaderIcon() {
      this._disconnectHeaderIcon();
      if (this.menu?._headerIcon) {
        const actor = this.menu._headerIcon;
        actor.reactive = true;
        actor.track_hover = true;
        actor.accessible_name = this._gettext(
          'Toggle Generative Noise Playback'
        );
        this._headerIconActor = actor;
        this._headerIconSignalId = actor.connect(
          'button-release-event',
          (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY) {
              return Clutter.EVENT_PROPAGATE;
            }
            this._onToggle?.();
            return Clutter.EVENT_STOP;
          }
        );
        this._headerIconTouchSignalId = actor.connect(
          'touch-event',
          (_actor, event) => {
            if (event.type() !== Clutter.EventType.TOUCH_END) {
              return Clutter.EVENT_PROPAGATE;
            }
            this._onToggle?.();
            return Clutter.EVENT_STOP;
          }
        );
      }
    }

    /**
     * Disconnects the current header icon click and touch handlers if attached.
     *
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
     *
     * @param {Gio.Icon} gicon - The new GIcon instance to apply.
     * @returns {void}
     */
    updateIcon(gicon) {
      this.gicon = gicon;
      if (this.menu) {
        this._disconnectHeaderIcon();
        this.menu.setHeader(
          gicon,
          this._gettext(MENU_HEADER_TITLE),
          this._gettext(MENU_HEADER_SUBTITLE)
        );
        this._connectHeaderIcon();
      }
    }

    /**
     * Updates the toggle button state, native menu ornaments, and active styling.
     *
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
     * Cleans up signal handlers, menu references, and callbacks on destruction.
     *
     * @returns {void}
     */
    destroy() {
      this._disconnectHeaderIcon();
      this._menuItems.clear();
      this._onToggle = null;
      this._onSelectProfile = null;
      this._isLoggingEnabled = () => false;
      this._gettext = (text) => text;
      super.destroy();
    }
  }
);

/**
 * @class GenerativeNoiseIndicator
 * @brief Manages the top panel system tray indicator and links it with the Quick Settings menu.
 */
export const GenerativeNoiseIndicator = GObject.registerClass(
  {
    GTypeName: 'GenerativeNoiseIndicator',
  },
  class GenerativeNoiseIndicator extends QuickSettings.SystemIndicator {
    /**
     * Initializes the status indicator and instantiates the managed QuickToggle.
     *
     * @param {object} options - Initial state and callback handlers forwarded to the toggle.
     * @param {Gio.Icon} options.initialIcon - Initial icon instance for the indicator and toggle.
     * @param {string} options.initialNoiseName - Localized abbreviated display name for active profile.
     * @param {() => void} [options.onToggle] - Callback invoked to toggle playback state.
     * @param {(profileType: string) => void} [options.onSelectProfile] - Callback invoked when a profile is selected.
     * @param {() => boolean} [options.isLoggingEnabled] - Returns whether verbose logging is enabled.
     * @param {(text: string) => string} [options.gettext] - Localization lookup function.
     * @returns {void}
     * @private
     */
    _init(options) {
      super._init();

      // Create the top panel status tray icon
      this._indicator = this._addIndicator();
      this._indicator.gicon = options.initialIcon;
      this._indicator.visible = false; // Hidden when inactive, visible during playback

      // Instantiate quick toggle and push to managed items array
      this.quickToggle = new GenerativeNoiseToggle(options);
      this.quickSettingsItems.push(this.quickToggle);
    }

    /**
     * Updates icon instances across both the top panel indicator and quick toggle.
     *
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
     *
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
     *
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
