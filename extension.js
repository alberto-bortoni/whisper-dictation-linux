/*
 * Dictation Indicator — GNOME Shell Extension (GNOME 45+)
 *
 * Polls /tmp/dictation_state and shows the current dictation state
 * in the top bar with an icon + short label.
 *
 * States:
 *   off            → (hidden)
 *   loading        → ⏳ LOAD
 *   ready          → 🎙 RDY
 *   recording_en   → 🔴 EN
 *   recording_es   → 🔴 ES
 *   transcribing   → ⏳ ...
 *   result         → 📋 CPY
 *   copied         → ✓ OK
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

const STATE_FILE = '/tmp/dictation_state';
const POLL_INTERVAL_MS = 500;

const STATE_DISPLAY = {
    'off':            {icon: '',   label: '',      visible: false, style: ''},
    'loading':        {icon: '⏳', label: 'LOAD',  visible: true,  style: 'dictation-loading'},
    'ready':          {icon: '🎙', label: 'RDY',   visible: true,  style: 'dictation-ready'},
    'recording_en':   {icon: '🔴', label: 'EN',    visible: true,  style: 'dictation-recording'},
    'recording_es':   {icon: '🔴', label: 'ES',    visible: true,  style: 'dictation-recording'},
    'transcribing':   {icon: '⏳', label: '...',   visible: true,  style: 'dictation-transcribing'},
    'result':         {icon: '📋', label: 'CPY',   visible: true,  style: 'dictation-result'},
    'copied':         {icon: '✓',  label: 'OK',    visible: true,  style: 'dictation-copied'},
};

export default class DictationIndicatorExtension extends Extension {
    enable() {
        this._indicator = new PanelMenu.Button(0.0, 'DictationIndicator', false);

        // Container box for icon + label
        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});

        this._iconLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-size: 13px; margin-right: 2px;',
        });

        this._textLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'dictation-label',
            style: 'font-size: 11px; font-weight: bold;',
        });

        this._box.add_child(this._iconLabel);
        this._box.add_child(this._textLabel);
        this._indicator.add_child(this._box);

        // Start hidden
        this._indicator.visible = false;

        // Add to panel (right side, before the aggregate menu)
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');

        // Track state for change detection
        this._lastState = '';

        // Start polling
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            this._updateState();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = null;
        }

        this._indicator?.destroy();
        this._indicator = null;
    }

    _updateState() {
        let state = 'off';
        try {
            const file = Gio.File.new_for_path(STATE_FILE);
            if (file.query_exists(null)) {
                const [ok, contents] = file.load_contents(null);
                if (ok) {
                    state = new TextDecoder().decode(contents).trim();
                }
            }
        } catch (e) {
            state = 'off';
        }

        // Only update UI if state changed
        if (state === this._lastState)
            return;

        this._lastState = state;

        const display = STATE_DISPLAY[state] || STATE_DISPLAY['off'];

        this._indicator.visible = display.visible;

        if (display.visible) {
            this._iconLabel.text = display.icon;
            this._textLabel.text = display.label;

            // Update style for different states
            // Remove all state classes first
            for (const s of Object.values(STATE_DISPLAY)) {
                if (s.style)
                    this._textLabel.remove_style_class_name(s.style);
            }
            if (display.style)
                this._textLabel.add_style_class_name(display.style);
        }
    }
}
