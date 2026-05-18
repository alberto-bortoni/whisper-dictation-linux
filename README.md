# Whisper Dictation for Linux

Keyboard-driven speech-to-text dictation for Linux (X11/GNOME), powered by OpenAI Whisper with a persistent model server and top bar state indicator.

## Keyboard Shortcuts

| Shortcut | Command | Action |
|----------|---------|--------|
| `Super+W` | `dictate.sh en` | Start/stop **English** recording |
| `Super+E` | `dictate.sh es` | Start/stop **Spanish** recording |
| `Super+R` | `dictate.sh copy` | Copy transcription to clipboard |
| `Super+C` | `dictate.sh cancel` | Cancel recording, discard audio |
| `Super+Shift+C` | `dictate.sh server-kill` | Cancel + unload model from RAM |

**Key behaviors:**
- First press of Super+W/E starts recording. Second press of *either* Super+W or Super+E stops it — language is locked when you start, not when you stop.
- If the model isn't loaded, it auto-loads on first use.
- Super+R only works when a transcription result is ready.
- Previous transcription persists until you start a new recording.
- No auto-typing — results go to clipboard only via Super+R.

## Top Bar Indicator

| Indicator | State | Meaning |
|-----------|-------|---------|
| *(hidden)* | Off | Model not loaded |
| ⏳ LOAD | Loading | Model loading into RAM |
| 🎙 RDY | Ready | Model loaded, waiting |
| 🔴 EN | Recording | Listening in English |
| 🔴 ES | Recording | Listening in Spanish |
| ⏳ ... | Transcribing | Processing audio |
| 📋 CPY | Result | Transcription ready — press Super+R |
| ✓ OK | Copied | In your clipboard — paste away |

## Files

```
dictation/
├── dictate.sh              # Main script (all shortcuts)
├── dictate-server.sh       # Server management (start/stop/restart/status)
├── whisper_server.py       # Persistent Whisper model server
├── benchmark_whisper.sh    # Performance testing tool
├── README.md               # This file
└── gnome-extension/
    └── dictation-indicator@abortoni/
        ├── metadata.json   # Extension metadata
        ├── extension.js    # Panel indicator logic
        └── stylesheet.css  # State colors
```

## Setup

### Step 1: Install dependencies

```bash
# System packages
sudo apt install xdotool xclip libnotify-bin alsa-utils

# Whisper (if not already installed)
conda activate whisper
pip install openai-whisper
```

### Step 2: Copy scripts to home directory

```bash
cp -r dictation/ ~/dictation/
chmod +x ~/dictation/dictate.sh
chmod +x ~/dictation/dictate-server.sh
chmod +x ~/dictation/whisper_server.py
```

### Step 3: Install the GNOME extension

```bash
# Copy extension to GNOME extensions directory
cp -r ~/dictation/gnome-extension/dictation-indicator@abortoni \
      ~/.local/share/gnome-shell/extensions/

# Enable the extension
gnome-extensions enable dictation-indicator@abortoni

# Restart GNOME Shell to load it (X11 only — log out/in on Wayland)
# Press Alt+F2, type 'r', press Enter
```

If `gnome-extensions enable` says the extension doesn't exist, restart GNOME Shell first (Alt+F2 → r → Enter), then try again.

### Step 4: Configure keyboard shortcuts

Settings → Keyboard → Keyboard Shortcuts → Custom Shortcuts → Add:

| Name | Command | Shortcut |
|------|---------|----------|
| Dictate EN | `/home/abortoni/dictation/dictate.sh en` | `Super+W` |
| Dictate ES | `/home/abortoni/dictation/dictate.sh es` | `Super+E` |
| Dictate Copy | `/home/abortoni/dictation/dictate.sh copy` | `Super+R` |
| Dictate Cancel | `/home/abortoni/dictation/dictate.sh cancel` | `Super+C` |
| Dictate Kill Server | `/home/abortoni/dictation/dictate.sh server-kill` | `Super+Shift+C` |

### Step 5 (optional): Auto-start server on login

Add to Startup Applications:
```
/home/abortoni/dictation/dictate-server.sh start
```

Or skip this — the server auto-starts on first Super+W/E press.

## Memory & Process Management

The `small` model uses ~1GB RAM. The server process is named `whisper-dictd` for easy identification.

```bash
# Check status
~/dictation/dictate-server.sh status

# Stop and free RAM
~/dictation/dictate-server.sh stop
# or: Super+Shift+C
# or: pkill -f whisper_server.py

# Switch model size
DICTATION_MODEL=base ~/dictation/dictate-server.sh start
```

## State File Protocol

The script writes state to `/tmp/dictation_state`. The GNOME extension polls this file every 500ms. Valid states: `off`, `loading`, `ready`, `recording_en`, `recording_es`, `transcribing`, `result`, `copied`.

## Troubleshooting

**Indicator not showing:** Restart GNOME Shell (Alt+F2 → r → Enter), then enable the extension with `gnome-extensions enable dictation-indicator@abortoni`.

**Super+R does nothing:** Check the indicator — it must show 📋 CPY. Super+R only works in that state.

**Server won't start:** Check `cat /tmp/whisper_server.log` for errors.

**Wrong mic:** Run `arecord -l` to list devices. The script uses the default ALSA device.
