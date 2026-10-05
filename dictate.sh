#!/bin/bash
###############################################################################
# dictate.sh — Unified Dictation Script
#
# Shortcuts:
#   dictate.sh [auto]       Super+W   Start/stop recording, language detected (EN or ES)
#   dictate.sh en|es                  Same, forcing the language (no shortcut; CLI only)
#   dictate.sh copy         Super+R   Copy last transcription to clipboard
#   dictate.sh cancel       Super+C   Cancel recording, discard audio
#   dictate.sh server-kill  Super+Shift+C  Cancel + unload model from RAM
###############################################################################

RECORDING="/tmp/dictation_recording.wav"
BACKUP_PREFIX="/tmp/dictation_backup_"   # rolling copies of the last 3 recordings
RESULT_FILE="/tmp/dictation_result.txt"
PID_FILE="/tmp/dictation_pid"
LANG_FILE="/tmp/dictation_lang"
STATE_FILE="/tmp/dictation_state"
SOCKET="/tmp/whisper_dictation.sock"
LOCK_FILE="/tmp/dictation_lock"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Helpers ──────────────────────────────────────────────────────────────────
write_state() {
    echo "$1" > "$STATE_FILE"
}

read_state() {
    cat "$STATE_FILE" 2>/dev/null || echo "off"
}

is_wayland() {
    [ "$XDG_SESSION_TYPE" = "wayland" ] || [ -n "$WAYLAND_DISPLAY" ]
}

# ── server-kill: cancel everything + unload model ────────────────────────────
if [ "$1" = "server-kill" ]; then
    # Cancel any active recording
    if [ -f "$PID_FILE" ]; then
        kill $(cat "$PID_FILE") 2>/dev/null
        rm -f "$PID_FILE" "$LANG_FILE" "$RECORDING" "$LOCK_FILE"
    fi

    # Kill server
    if pgrep -f "whisper_server.py" >/dev/null 2>&1; then
        pkill -f "whisper_server.py"
        rm -f /tmp/whisper_server.pid /tmp/whisper_dictation.sock
    fi

    rm -f "$RESULT_FILE"
    write_state "off"
    exit 0
fi

# ── cancel: stop recording, discard audio ────────────────────────────────────
if [ "$1" = "cancel" ]; then
    if [ -f "$PID_FILE" ]; then
        kill $(cat "$PID_FILE") 2>/dev/null
        rm -f "$PID_FILE" "$LANG_FILE" "$RECORDING" "$LOCK_FILE"
        write_state "ready"
    fi
    exit 0
fi

# ── copy: copy last result to clipboard ──────────────────────────────────────
if [ "$1" = "copy" ]; then
    STATE=$(read_state)
    if [ "$STATE" = "result" ] && [ -f "$RESULT_FILE" ]; then
        # Clipboard. wl-copy is the native Wayland path; xclip still works there
        # too because mutter bridges the X and Wayland selections, so it stays
        # the fallback (and is the only option on X11).
        if is_wayland && command -v wl-copy >/dev/null 2>&1; then
            wl-copy < "$RESULT_FILE"
        else
            xclip -selection clipboard < "$RESULT_FILE"
        fi
        sleep 0.1

        if is_wayland; then
            # xdotool is X11-only. Its XTEST events land inside Xwayland, which
            # has no focused X11 client to deliver them to once every real app
            # window is Wayland-native — so the keystroke goes nowhere. Hand the
            # paste to the GNOME extension, which injects it through Clutter's
            # virtual input device at the compositor level. The extension also
            # waits for Super to be released and then writes "copied"/"ready".
            write_state "paste"
            # Safety net: if the extension isn't loaded, don't strand the
            # indicator on "paste" forever. Text is on the clipboard regardless.
            (sleep 5 && [ "$(read_state)" = "paste" ] && write_state "ready") &
        else
            # X11: release Super before pasting, so the synthetic Ctrl+V isn't
            # delivered as Super+Ctrl+V. Don't use xdotool's --clearmodifiers,
            # which "restores" the modifier afterwards and can leave Super
            # virtually held if the user lets go during the paste.
            # Note the capitalised keysyms — "super_l"/"super_r" are not valid
            # key names and xdotool silently ignores them.
            xdotool keyup Super_L Super_R
            xdotool key ctrl+v
            write_state "copied"
            # Reset to ready after a beat so the indicator shows "copied" briefly
            (sleep 2 && echo "ready" > "$STATE_FILE") &
        fi
    fi
    exit 0
fi

# ── Validate language ────────────────────────────────────────────────────────
LANG="${1:-auto}"
if [[ "$LANG" != "en" && "$LANG" != "es" && "$LANG" != "auto" ]]; then
    exit 1
fi

# ── If currently recording → stop and transcribe (any dictation key stops it)
if [ -f "$PID_FILE" ]; then
    # Prevent double-tap race
    if [ -f "$LOCK_FILE" ]; then
        exit 0
    fi
    touch "$LOCK_FILE"

    # Get the language that was set at recording start
    LANG=$(cat "$LANG_FILE" 2>/dev/null || echo "en")

    kill $(cat "$PID_FILE") 2>/dev/null
    rm -f "$PID_FILE" "$LANG_FILE"

    # Check audio exists
    if [ ! -f "$RECORDING" ] || [ ! -s "$RECORDING" ]; then
        rm -f "$RECORDING" "$LOCK_FILE"
        write_state "ready"
        exit 0
    fi

    # Auto-start server if not running
    if [ ! -S "$SOCKET" ]; then
        write_state "loading"
        "$SCRIPT_DIR/dictate-server.sh" start >/dev/null 2>&1
        # Wait for socket
        for i in $(seq 1 60); do
            [ -S "$SOCKET" ] && break
            sleep 0.5
        done
        if [ ! -S "$SOCKET" ]; then
            rm -f "$RECORDING" "$LOCK_FILE"
            write_state "off"
            exit 1
        fi
    fi

    # Rotate rolling backups (newest = _1) BEFORE anything can go wrong,
    # so a failed transcription never loses the audio.
    rm -f "${BACKUP_PREFIX}3.wav"
    [ -f "${BACKUP_PREFIX}2.wav" ] && mv "${BACKUP_PREFIX}2.wav" "${BACKUP_PREFIX}3.wav"
    [ -f "${BACKUP_PREFIX}1.wav" ] && mv "${BACKUP_PREFIX}1.wav" "${BACKUP_PREFIX}2.wav"
    cp "$RECORDING" "${BACKUP_PREFIX}1.wav"

    write_state "transcribing"

    # Timeout proportional to audio length: S16_LE 16kHz mono = 32000 bytes/s.
    # 120s floor + 1x realtime headroom (observed GPU speed is ~0.5x realtime).
    WAV_BYTES=$(stat -c%s "$RECORDING")
    TIMEOUT=$(( 120 + (WAV_BYTES - 44) / 32000 ))

    # Send to whisper server
    RESPONSE=$(python3 -c "
import socket, json, sys
sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    sock.connect('$SOCKET')
    sock.settimeout($TIMEOUT)
    request = json.dumps({
        'command': 'transcribe',
        'audio_path': '$RECORDING',
        'language': '$LANG'
    })
    sock.sendall(request.encode('utf-8'))
    sock.shutdown(socket.SHUT_WR)
    data = b''
    while True:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
    response = json.loads(data.decode('utf-8'))
    if response.get('status') == 'ok':
        print(response.get('text', ''))
    else:
        print('', end='')
except Exception:
    print('', end='')
finally:
    sock.close()
")

    rm -f "$RECORDING"

    if [ -n "$RESPONSE" ]; then
        echo "$RESPONSE" > "$RESULT_FILE"
        write_state "result"
    else
        write_state "ready"
    fi

    rm -f "$LOCK_FILE"

else
    # ── No active recording → Start recording ────────────────────────────

    if [ -f "$LOCK_FILE" ]; then
        exit 0
    fi

    # Auto-start server if not running
    if [ ! -S "$SOCKET" ]; then
        write_state "loading"
        "$SCRIPT_DIR/dictate-server.sh" start >/dev/null 2>&1
        for i in $(seq 1 60); do
            [ -S "$SOCKET" ] && break
            sleep 0.5
        done
        if [ ! -S "$SOCKET" ]; then
            write_state "off"
            exit 1
        fi
    fi

    # Delete previous result when starting new recording
    rm -f "$RESULT_FILE"

    write_state "recording_${LANG}"
    arecord -f S16_LE -r 16000 -c 1 "$RECORDING" &
    echo $! > "$PID_FILE"
    echo "$LANG" > "$LANG_FILE"
fi
