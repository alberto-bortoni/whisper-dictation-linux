# whisper-dictation

Keyboard-driven, GPU-accelerated speech-to-text dictation for Linux + GNOME. Powered by [faster-whisper](https://github.com/SYSTRAN/faster-whisper) with a persistent model server and a top-bar state indicator.

## How it works

```
Super+W ──────────► dictate.sh ──► arecord ──► /tmp/dictation_recording.wav
                                                          │
                         (second press of Super+W stops) │
                                                          ▼
                              Unix socket  ──► whisper_server.py (model resident in VRAM)
                                                          │
                                                          ▼
                                              /tmp/dictation_result.txt
                                                          │
Super+R ──► dictate.sh copy ──► xclip + xdotool ctrl+v ──┘

GNOME extension polls /tmp/dictation_state every 500 ms and renders the top-bar pill.
```

There is one dictation key for both English and Spanish: the server detects which of the two you spoke (it never picks any other language) and transcribes in it. A dictation is transcribed in a single language — don't switch mid-recording. `dictate.sh en` / `dictate.sh es` force a language from the command line; forcing the wrong one makes Whisper translate instead of transcribe, which is why there is no per-language shortcut. Set `DICTATION_AUTO_LANGS` (default `en,es`) to change the candidate languages. There is no auto-typing — transcribed text is held until you explicitly paste it with `Super+R`.

## Requirements

### Hardware
- An NVIDIA GPU with ≥4 GB VRAM and a working CUDA-capable driver. The default model (`large-v3-turbo`, float16) needs ~3 GB VRAM. CPU-only mode is supported but slow; see [Switching device / model](#switching-device--model).
- A working microphone reachable through ALSA (`arecord -l` should list at least one capture device).

### Software
- Ubuntu 24.04 (or any distro with **GNOME Shell 45 or 46**, X11 or Wayland).
- An NVIDIA driver + CUDA runtime (verified with `nvidia-smi`).
- `conda` (Miniconda or Anaconda).
- The system packages listed in [Step 1](#step-1-system-packages).

> **A note on ALSA.** This project never reconfigures audio. It records with a plain `arecord -f S16_LE -r 16000 -c 1`, which uses your default ALSA device. If your default device is wrong, fix it in your sound settings — do **not** edit ALSA config files for this project.

## Install

### Step 0: Clone the repo to the expected location

The scripts find each other by relative path, but the keyboard shortcuts you'll bind in Step 5 reference an absolute path. The convention used here is `~/.local/share/whisper-dictation/`. Anywhere else is fine, but if you change it, you must change it everywhere (shortcuts, systemd unit if used, this README's examples).

```bash
git clone <your-fork-url> ~/.local/share/whisper-dictation
cd ~/.local/share/whisper-dictation
chmod +x dictate.sh dictate-server.sh whisper_server.py
```

### Step 1: System packages

```bash
sudo apt install alsa-utils xclip xdotool libnotify-bin
```

- `alsa-utils` — provides `arecord` (already on most Ubuntu installs).
- `xclip` + `xdotool` — clipboard + simulated `Ctrl+V` for `Super+R`. X11 only. (Wayland users: see [Wayland note](#wayland-note).)
- `libnotify-bin` — `notify-send` for user-visible errors.

### Step 2: NVIDIA driver / CUDA sanity check

```bash
nvidia-smi
```

Should print your GPU, the driver version, and the supported CUDA version. If this command is missing or errors, install the NVIDIA driver from "Software & Updates → Additional Drivers" first and reboot.

### Step 3: Python environment

Create a dedicated conda env and install PyTorch with CUDA + faster-whisper:

```bash
conda create -n whisper python=3.11 -y
conda activate whisper
pip install "torch>=2.2" --index-url https://download.pytorch.org/whl/cu121
pip install faster-whisper
```

> The exact `cu121`/`cu124`/`cu128` wheel index URL depends on your driver's supported CUDA version. The version printed by `nvidia-smi` is an upper bound, not a requirement — PyTorch's CUDA wheels ship their own runtime. The CUDA 12.1 wheels work fine on drivers reporting CUDA 12.2+.

Verify GPU access from Python:

```bash
python -c "import torch; print('cuda:', torch.cuda.is_available(), '|', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'cpu only')"
```

Expected: `cuda: True | NVIDIA <your GPU model>`. If you see `cuda: False`, do not continue — the server will silently fall back to CPU and be slow.

### Step 4: Download the model (first run)

The default model is `mobiuslabsgmbh/faster-whisper-large-v3-turbo` (~1.6 GB on disk, ~3 GB in VRAM, float16). It's cached in `~/.cache/huggingface/hub/` after the first download.

Start the server **with network access enabled** for the first run only, so it can fetch the model:

```bash
DICTATION_LOCAL_ONLY=0 ./dictate-server.sh start
```

Wait for `Model loaded in X.Xs on cuda/float16 — server ready!` in `/tmp/whisper_server.log`. Subsequent starts use the cache and don't need network.

### Step 5: Install the GNOME extension (top-bar indicator)

The indicator is a small GNOME Shell extension, built from `extension.js`, `metadata.json`, and `stylesheet.css` in this repo. It polls `/tmp/dictation_state` every 500 ms and shows the current state.

```bash
mkdir -p ~/.local/share/gnome-shell/extensions/dictation-indicator@abortoni
cp extension.js metadata.json stylesheet.css \
   ~/.local/share/gnome-shell/extensions/dictation-indicator@abortoni/

# Reload GNOME Shell so it picks up the new extension:
#  - X11:     Alt+F2, type 'r', Enter
#  - Wayland: log out and log back in (Alt+F2 'r' does not work)

gnome-extensions enable dictation-indicator@abortoni
gnome-extensions info dictation-indicator@abortoni   # should show "State: ENABLED"
```

The indicator is hidden whenever the state is `off` (no server running). It will appear the moment something writes a non-`off` state to `/tmp/dictation_state`.

### Step 6: Bind keyboard shortcuts (do this by hand)

> ⚠️ This is the step most likely to clash with existing bindings. **Don't blindly accept the defaults below if you already use those keys for something else.** GNOME will silently override system bindings with your custom one and not warn you.

The defaults this project uses:

| Action | Suggested shortcut | Command (replace `<HOME>` with your `$HOME`) |
|---|---|---|
| Start/stop dictation (EN/ES auto-detected) | `Super+W` | `<HOME>/.local/share/whisper-dictation/dictate.sh auto` |
| Paste last transcription | `Super+R` | `<HOME>/.local/share/whisper-dictation/dictate.sh copy` |
| Cancel current recording | `Super+C` | `<HOME>/.local/share/whisper-dictation/dictate.sh cancel` |
| Kill server + unload model | `Super+Shift+C` | `<HOME>/.local/share/whisper-dictation/dictate.sh server-kill` |

**Check for conflicts first.** Open Settings → Keyboard → View and Customize Shortcuts, search for `Super+W`, `Super+R`, etc. Common collisions:
- `Super+W` is not bound by default on GNOME 46, but window managers like `tiling-shell` or `pop-shell` may grab it.
- `Super+R` is unbound by default but is muscle memory for "run" on Windows.

If any of those are taken and you don't want to give them up, pick any other free combo — the script doesn't care which keys trigger it.

**To bind them:** Settings → Keyboard → Keyboard Shortcuts → scroll to the bottom → **Custom Shortcuts** → click **+** for each row in the table above. Use the absolute path to `dictate.sh` (no `~` — GNOME doesn't expand it).

### Step 7: End-to-end verification

1. `./dictate-server.sh status` → `Running (PID …, ~NNN MB RAM)`.
2. Top bar should show `🎙 RDY` (green).
3. Press your start-EN shortcut → indicator changes to `🔴 EN` (red).
4. Speak a sentence, press start-EN again → indicator briefly shows `⏳ ...` then `📋 CPY`.
5. Focus a text field, press your paste shortcut → text appears, indicator shows `✓ OK`, then back to `🎙 RDY`.

`/tmp/whisper_server.log` should now have a `Done in X.Xs` line.

### Step 8 (optional): Auto-start the server on login

Two options. The systemd unit is the cleaner one.

**Option A — Startup Applications (simpler).** Open `gnome-session-properties` (install `gnome-startup-applications` if missing) and add a new entry:

- Name: `whisper-dictation server`
- Command: `<HOME>/.local/share/whisper-dictation/dictate-server.sh start`

**Option B — systemd `--user` unit (recommended).** Create `~/.config/systemd/user/whisper-dictation.service`:

```ini
[Unit]
Description=whisper-dictation persistent model server
After=graphical-session.target

[Service]
Type=simple
ExecStart=%h/.local/share/whisper-dictation/dictate-server.sh start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

Then:

```bash
systemctl --user daemon-reload
systemctl --user enable --now whisper-dictation.service
journalctl --user -u whisper-dictation.service -f   # follow logs
```

To skip auto-start entirely: do nothing — the server lazy-loads on the first `Super+W` press. The first dictation after boot will pay the ~3 s model-load cost.

## Daily usage

| State indicator | Meaning |
|---|---|
| *(hidden)* | Server not running |
| ⏳ LOAD | Model loading into VRAM |
| 🎙 RDY | Server ready, idle |
| 🔴 EN / 🔴 ES | Currently recording |
| ⏳ ... | Transcribing |
| 📋 CPY | Result ready — press your paste shortcut |
| ✓ OK | Text pasted to focused window |

Commands you might run by hand:

```bash
./dictate-server.sh status     # is the server alive?
./dictate-server.sh stop       # free the VRAM
./dictate-server.sh restart    # reload model (e.g. after changing DICTATION_MODEL)
tail -f /tmp/whisper_server.log
```

## Switching device / model

All overrides go in the environment when starting the server.

| Variable | Default | Effect |
|---|---|---|
| `DICTATION_MODEL` | `mobiuslabsgmbh/faster-whisper-large-v3-turbo` | Any faster-whisper / HF model ID (e.g. `Systran/faster-whisper-small`, `distil-large-v3`). |
| `DICTATION_DEVICE` | `cuda` | Set to `cpu` for CPU-only inference. |
| `DICTATION_COMPUTE_TYPE` | `float16` on cuda, `int8` on cpu | `float32` / `float16` / `int8_float16` / `int8`. |
| `DICTATION_LOCAL_ONLY` | `1` | Set to `0` to allow HuggingFace network lookups (needed only when downloading a new model). |

Examples:

```bash
# Try the smaller, faster Systran small model
DICTATION_MODEL=Systran/faster-whisper-small ./dictate-server.sh restart

# CPU fallback for a no-GPU machine
DICTATION_DEVICE=cpu DICTATION_COMPUTE_TYPE=int8 ./dictate-server.sh restart
```

## File map

```
~/.local/share/whisper-dictation/
├── dictate.sh            Entry point bound to your shortcuts.
├── dictate-server.sh     Server lifecycle (start/stop/restart/status).
├── whisper_server.py     Persistent faster-whisper server (Unix socket).
├── extension.js          GNOME extension — polls /tmp/dictation_state.
├── metadata.json         GNOME extension manifest.
├── stylesheet.css        GNOME extension state colors.
├── README.md             You are here.
└── CLAUDE.md             Context for AI assistants editing this repo.
```

Runtime IPC files (all under `/tmp`, recreated each session):

| File | Purpose |
|---|---|
| `/tmp/dictation_state` | Current state — polled by the GNOME extension |
| `/tmp/dictation_recording.wav` | In-progress recording |
| `/tmp/dictation_result.txt` | Last transcription |
| `/tmp/dictation_pid` | `arecord` PID for the active recording |
| `/tmp/dictation_lang` | Language locked at recording start |
| `/tmp/dictation_lock` | Race lock for double-tap |
| `/tmp/whisper_dictation.sock` | Server's Unix socket |
| `/tmp/whisper_server.pid` | Server PID |
| `/tmp/whisper_server.log` | Server log |

## Wayland note

Steps 1–5 work identically on Wayland, but the **paste** step (`Super+R`) uses `xclip` + `xdotool`, both X11-only. On Wayland the script will appear to do nothing on paste. Quick fixes:

- Easy: drop the auto-paste — set the result to the clipboard with `wl-copy` instead, then paste manually with `Ctrl+V`. Edit `dictate.sh` to replace the `xclip` line with `wl-copy < "$RESULT_FILE"` and remove the `xdotool` line.
- Harder: install `ydotool` (it needs the `uinput` kernel module + a system service running as root) and replace `xdotool key ctrl+v` with `ydotool key 29:1 47:1 47:0 29:0`.

This isn't fixed in the script today because it's brittle and the author runs X11.

## Troubleshooting

**Indicator never appears**
1. `gnome-extensions info dictation-indicator@abortoni` — is `State: ENABLED`?
2. Did you reload the shell after copying the files in (Alt+F2 → `r` on X11, log out/in on Wayland)?
3. Look at `journalctl /usr/bin/gnome-shell -f` while pressing your shortcut.

**Server fails to load model**
- Read `/tmp/whisper_server.log`. The most common cause is `DICTATION_LOCAL_ONLY=1` with no cached model — set `DICTATION_LOCAL_ONLY=0` once to let it download.
- `nvidia-smi` while the server is "loading" — if VRAM is filling up but never finishing, your driver/CUDA may be too old for the float16 path. Try `DICTATION_COMPUTE_TYPE=int8_float16` or `int8`.

**Dictation works but is slow**
- Confirm the server is on the GPU: `tail -n 5 /tmp/whisper_server.log` should say `on cuda/float16`. If it says `cpu`, `DICTATION_DEVICE` was wrong or torch can't see CUDA — re-run the verification command in Step 3.
- Long audio (>2 min) is bottlenecked by faster-whisper's `beam_size=5` decode. Reducing it would speed transcription at the cost of accuracy; edit `whisper_server.py` if you want to A/B.

**Wrong microphone**
- `arecord -l` lists capture devices. Change your **default** ALSA device through your OS sound settings (GNOME → Settings → Sound → Input). Do not edit `~/.asoundrc` for this project unless you already know what you're doing — see the note at the top.

**Super+R does nothing**
- It only fires when the state is `result` (indicator: 📋 CPY). If you've already pasted once or started a new recording, the result is gone and you'll need to re-dictate.

**Shortcuts stopped working after a system update**
- GNOME custom shortcuts occasionally lose their commands across major upgrades. Re-check Step 6.

**Server crashes with `CUDA failed with error unknown error` after laptop suspend / resume**
- The proprietary NVIDIA driver drops VRAM contents on suspend by default. After resume, `nvidia-smi` looks healthy but any new CUDA compute context fails to initialise. Reproduces every suspend/resume cycle whether or not the server was running at the time.
- One-shot rescue (no reboot): `sudo rmmod nvidia_uvm && sudo modprobe nvidia_uvm`. Then re-launch the server.
- Permanent fix — tell the driver to preserve VRAM across suspend (NVIDIA's official mechanism, used by the already-enabled `nvidia-suspend.service` / `nvidia-resume.service` units):
  ```bash
  echo 'options nvidia NVreg_PreserveVideoMemoryAllocations=1' | \
      sudo tee /etc/modprobe.d/nvidia-power-management.conf
  sudo update-initramfs -u
  sudo reboot
  ```
  After reboot, verify with `cat /proc/driver/nvidia/params | grep Preserve` — should read `PreserveVideoMemoryAllocations: 1`.
- Confirm the three NVIDIA suspend services are enabled (they ship with `nvidia-utils-*` but a few setups have them masked):
  ```bash
  systemctl is-enabled nvidia-suspend.service nvidia-resume.service nvidia-hibernate.service
  ```
- Tradeoff: suspend takes a couple of seconds longer because used VRAM (~3 GB with the default model loaded) is serialised into system RAM.

## License

MIT — see `LICENSE`.
