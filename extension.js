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
 *   recording_auto → 🔴 REC  (language detected after recording)
 *   transcribing   → ⏳ ...
 *   result         → 📋 CPY
 *   paste          → 📋 PST   (Wayland only — see below)
 *   copied         → ✓ OK
 *
 * Wayland paste
 * -------------
 * xdotool cannot paste on Wayland: its XTEST events stay inside Xwayland,
 * which has no focused X11 client to deliver them to (every real app window
 * is Wayland-native). So on Wayland dictate.sh puts the text on the clipboard
 * and writes the state `paste`; this extension sees that transition and injects
 * Ctrl+V through Clutter's virtual input device, which runs at the compositor
 * level and therefore reaches Wayland-native windows.
 *
 * The virtual device only emits events — it never grabs or filters input, so
 * it cannot interfere with other extensions or applications.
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

// The paste is triggered by Super+R, so Super is still physically held when we
// get here. Injecting Ctrl+V while it is down delivers Super+Ctrl+V, which no
// app treats as paste — so wait for the user to let go of Super first.
const MOD_POLL_MS = 50;
const MOD_MAX_WAIT_MS = 2000;

// How long the ✓ OK indicator stays up before falling back to ready.
const COPIED_LINGER_MS = 2000;

const STATE_DISPLAY = {
    'off':            {icon: '',   label: '',      visible: false, style: ''},
    'loading':        {icon: '⏳', label: 'LOAD',  visible: true,  style: 'dictation-loading'},
    'ready':          {icon: '🎙', label: 'RDY',   visible: true,  style: 'dictation-ready'},
    'recording_en':   {icon: '🔴', label: 'EN',    visible: true,  style: 'dictation-recording'},
    'recording_es':   {icon: '🔴', label: 'ES',    visible: true,  style: 'dictation-recording'},
    'recording_auto': {icon: '🔴', label: 'REC',   visible: true,  style: 'dictation-recording'},
    'transcribing':   {icon: '⏳', label: '...',   visible: true,  style: 'dictation-transcribing'},
    'result':         {icon: '📋', label: 'CPY',   visible: true,  style: 'dictation-result'},
    'paste':          {icon: '📋', label: 'PST',   visible: true,  style: 'dictation-result'},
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

        // Never act on the first state we observe. A stale `paste` left in
        // /tmp from a previous session would otherwise fire a paste into
        // whatever happens to be focused right after login.
        this._armed = false;

        this._virtualKeyboard = null;
        this._modTimerId = null;
        this._resetTimerId = null;

        // Start polling
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            this._updateState();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        for (const id of ['_timerId', '_modTimerId', '_resetTimerId']) {
            if (this[id]) {
                GLib.source_remove(this[id]);
                this[id] = null;
            }
        }

        this._virtualKeyboard = null;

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

        const wasArmed = this._armed;
        this._armed = true;
        this._lastState = state;

        // Edge-triggered: one paste per transition into `paste`, never on the
        // first observation after enable().
        if (state === 'paste' && wasArmed)
            this._pasteWhenSuperReleased(0);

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

    _writeState(state) {
        try {
            GLib.file_set_contents(STATE_FILE, `${state}\n`);
            this._lastState = state;
        } catch (e) {
            logError(e, 'dictation-indicator: could not write state');
        }
    }

    // Poll the modifier mask until Super is up, then paste. Gives up after
    // MOD_MAX_WAIT_MS and pastes anyway rather than swallowing the request.
    _pasteWhenSuperReleased(waitedMs) {
        if (this._modTimerId) {
            GLib.source_remove(this._modTimerId);
            this._modTimerId = null;
        }

        const [, , mods] = global.get_pointer();
        const superHeld = (mods & Clutter.ModifierType.MOD4_MASK) !== 0;

        if (superHeld && waitedMs < MOD_MAX_WAIT_MS) {
            this._modTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MOD_POLL_MS, () => {
                this._modTimerId = null;
                this._pasteWhenSuperReleased(waitedMs + MOD_POLL_MS);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        this._sendCtrlV();
        this._writeState('copied');

        this._resetTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COPIED_LINGER_MS, () => {
            this._resetTimerId = null;
            // Don't stomp a recording the user has already started.
            if (this._lastState === 'copied')
                this._writeState('ready');
            return GLib.SOURCE_REMOVE;
        });
    }

    _sendCtrlV() {
        try {
            if (!this._virtualKeyboard) {
                const seat = Clutter.get_default_backend().get_default_seat();
                this._virtualKeyboard =
                    seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            }

            // notify_keyval takes microseconds; get_monotonic_time() is exactly
            // the clock mutter stamps real input events with.
            const t = GLib.get_monotonic_time();
            const vk = this._virtualKeyboard;

            vk.notify_keyval(t, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            vk.notify_keyval(t, Clutter.KEY_v, Clutter.KeyState.PRESSED);
            vk.notify_keyval(t, Clutter.KEY_v, Clutter.KeyState.RELEASED);
            vk.notify_keyval(t, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        } catch (e) {
            logError(e, 'dictation-indicator: paste injection failed');
        }
    }
}
