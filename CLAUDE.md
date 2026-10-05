# CLAUDE.md — whisper-dictation

Project context for AI assistants working on this repo. Read this first; the human shouldn't have to re-explain everything.

## What this is

Keyboard-driven dictation tool for Linux. Pipeline:

1. User hits `Super+W` (`dictate.sh auto` — one key for English and Spanish; the server detects which)
2. `dictate.sh` starts `arecord` writing to `/tmp/dictation_recording.wav`
3. User hits `Super+W` again to stop
4. Audio is sent over a Unix socket to a persistent server (`whisper_server.py`) that keeps the whisper model resident in RAM
5. Transcribed text is written to `/tmp/dictation_result.txt`
6. User hits `Super+R` to paste it (currently via `xclip` + `xdotool ctrl+v`)
7. A GNOME shell extension polls `/tmp/dictation_state` every 500ms and shows the current state in the top bar

## Hardware / environment

- **NVIDIA RTX A1000 6GB Laptop** (Ampere, driver 535.288.01, CUDA 12.2)
- **Ubuntu 24**, GNOME 46, **Wayland since 2026-08-06** — before that the machine ran **Xorg**, which is why the X11-only tooling worked for so long. See "Session flipped from Xorg to Wayland" under Environmental gotchas.
- Conda env: `whisper` (currently has `openai-whisper`, CPU-only inference today)
- Development repo lives at `~/Documents/src/whisper-dictation/`
- **The shortcuts do not run that repo.** They run a second clone at `~/.local/share/whisper-dictation/` (real files, deliberately not a symlink). It is the deployed copy, and it drifts — it sat 3 commits behind for a month, still carrying the hard-coded 120s socket timeout after that bug was fixed. **After changing `dictate.sh`, `dictate-server.sh` or `whisper_server.py`, deploy it:**
  ```bash
  git -C ~/.local/share/whisper-dictation pull ~/Documents/src/whisper-dictation main
  ```
  Verify what the shortcuts actually point at with:
  `gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings` and then the `command` key of each entry.
- GNOME extension installed at `~/.local/share/gnome-shell/extensions/dictation-indicator@abortoni/` — also a copy, deploy `extension.js` / `metadata.json` / `stylesheet.css` there and **log out and back in** (on Wayland `Alt+F2` → `r` does not work)

## File map

```
whisper-dictation/
├── dictate.sh            # Main entry, called by shortcuts. Records, dispatches to server.
├── dictate-server.sh     # Server lifecycle (start/stop/restart/status). Activates conda env.
├── whisper_server.py     # Unix-socket server keeping the model loaded.
├── extension.js          # GNOME extension — polls /tmp/dictation_state
├── metadata.json         # GNOME extension manifest (shell-version 45/46)
├── stylesheet.css        # GNOME extension state colors
├── README.md             # User-facing docs (NEEDS REWRITE — see below)
└── CLAUDE.md             # This file
```

## IPC files (all in /tmp)

| File | Purpose |
|---|---|
| `/tmp/dictation_state` | Current state string, polled by GNOME extension |
| `/tmp/dictation_recording.wav` | In-progress recording |
| `/tmp/dictation_result.txt` | Last transcription text (written by both client and server) |
| `/tmp/dictation_backup_{1,2,3}.wav` | Rolling backups of the last 3 recordings (newest = 1); cleared on reboot like all of /tmp |
| `/tmp/dictation_pid` | arecord PID for the active recording |
| `/tmp/dictation_lang` | Language locked at recording start |
| `/tmp/dictation_lock` | Race lock for double-tap |
| `/tmp/whisper_dictation.sock` | Unix socket for whisper server |
| `/tmp/whisper_server.pid` | Whisper server PID |
| `/tmp/whisper_server.log` | Whisper server log |

States: `off`, `loading`, `ready`, `recording_en`, `recording_es`, `recording_auto`, `transcribing`, `result`, `paste`, `copied`

`paste` is Wayland-only: `dictate.sh copy` sets it to ask the GNOME extension to inject Ctrl+V, and the extension writes `copied` once it has. On X11 `dictate.sh` pastes with `xdotool` itself and `paste` is never used.

## Current pain point

5-minute dictations take a long time to transcribe (the user says "very long" — likely ~60–120s). Causes:

1. `whisper_server.py` passes `fp16=False` to `model.transcribe()`
2. Runtime is `openai-whisper`, which is slower than `faster-whisper` on the same hardware
3. The GPU sits idle (torch device never set to cuda)

The A1000 has 6GB VRAM and Ampere tensor cores — plenty of headroom for `large-v3-turbo` (~3GB).

## Planned work (priority order)

### 1. GPU + faster-whisper migration
Replace `openai-whisper` with `faster-whisper` (CTranslate2 backend). Expected ~4–8× speedup on this hardware. Use `device="cuda"`, `compute_type="float16"`. Update `whisper_server.py`'s import, `load_model`, and the `transcribe()` call (faster-whisper returns segments, not a dict — adjust the response builder).

### 2. VAD filtering
faster-whisper has built-in Silero VAD via `vad_filter=True`. Strips silences before transcription. Significant win for dictation with thinking pauses.

### 3. Bump default model
`small` → `large-v3-turbo`. Better accuracy at similar or better speed than CPU `small` today. Keep the `DICTATION_MODEL` env override so the user can A/B.

### 4. Wayland clipboard fix — **DONE (2026-08-13)**
Implemented; see "Session flipped from Xorg to Wayland" under Environmental gotchas for the full story. Summary: `dictate.sh copy` now branches on `is_wayland()`, prefers `wl-copy` when installed (falls back to `xclip`, which still works via mutter's selection bridge), and delegates the Ctrl+V keystroke to the GNOME extension instead of `xdotool`.

`ydotool` was evaluated and rejected: Ubuntu 24.04 ships 0.1.8, whose package contains **only** `/usr/bin/ydotool` — no `ydotoold` daemon, no udev rule, no systemd unit. It would need root, a `/dev/uinput` udev rule, adding the user to the `input` group, and a re-login, and it still has no way to release a held modifier. The extension route needs none of that.

### 5. Documentation overhaul (README.md)
The current README has the basics but a clean replication on a fresh laptop has gaps. Rewrite to cover end-to-end:

- **Prerequisites**: NVIDIA driver + CUDA verification, conda/miniconda, GNOME 45+, Wayland-vs-X11 differences, required system packages (`alsa-utils`, `wl-clipboard`, `libnotify-bin`)
- **Install paths and why**: `~/whisper-dictation/` for the project; `~/.local/share/gnome-shell/extensions/<uuid>/` for the extension (standard XDG user-scope location per GNOME's extension docs — confirmed correct)
- **Conda env setup**: Create `whisper` env, install `faster-whisper` and torch with CUDA, verify `torch.cuda.is_available()` and that the device is the A1000
- **Keyboard shortcuts**: Step-by-step via Settings → Keyboard → Custom Shortcuts. Existing README has this; keep, but parameterize the path so it isn't hardcoded to `/home/abortoni/`.
- **GNOME extension install**: Copy directory, run `gnome-extensions enable`, restart shell. On Wayland the Alt+F2 → r trick doesn't work — must log out / back in. Document both.
- **Auto-start on login**: Startup Applications entry (simple) OR a systemd `--user` unit (cleaner, restart-on-failure). Probably document the systemd version as recommended.
- **Verification steps**: How to know each piece is working (server status, socket exists, extension visible, state file updates as you dictate)
- **Troubleshooting**: existing items + GPU/CUDA issues (driver mismatch, OOM, conda env missing) + Wayland clipboard issues

Goal: a "fresh Ubuntu 24 laptop → working dictation" path that another competent Linux user can follow without guesswork.

## Diagnostics to run first (before changing code)

```bash
conda activate whisper
pip list | grep -iE "whisper|torch|ctranslate|faster"
python -c "import torch; print('torch:', torch.__version__, '| cuda:', torch.cuda.is_available(), '| cuda ver:', torch.version.cuda)"
echo "Session: $XDG_SESSION_TYPE"
nvidia-smi | head -20
```

This determines whether torch+CUDA are already installed (just add `faster-whisper`) or whether the env is pure-CPU (full reinstall path).

## Auto language mode (on `main`, deployed 2026-10-05)

Super+W runs `dictate.sh auto`, the only dictation shortcut (Super+E/Spanish was removed 2026-10-05 at the user's request; they only speak EN or ES and never switch mid-dictation). `auto` is also the default when no argument is given; `en`/`es` remain as CLI-only forced modes. `dictate.sh auto` records without a language; the server runs `detect_language()` and takes the more probable of `DICTATION_AUTO_LANGS` (default `en,es`) rather than Whisper's unrestricted top pick, which can land on Portuguese/Galician. Logged as `Detected: en=… es=… → xx`. Costs ~0.45s per dictation (one extra encoder pass on the first 30s — inherent to any auto-detect, VAD is not the cost). Tested 2026-10-05 on 3 real dictations at full length, 3s and 1.5s: 9/9 correct, none borderline. Motivation: pressing Super+W on Spanish speech makes Whisper *translate* to English rather than transcribe. Forced `en`/`es` still work. The extension needs a re-login to show `recording_auto` (an old extension maps unknown states to hidden).

## Known bugs

### End-of-dictation hallucination ("haywire tail")

**Status:** fix committed on branch `fix-tail-hallucination` (not merged). User wants to A/B test before merging — do not merge into `main` until they confirm.

**Symptom:** On longer dictations — especially ones that end on trailing silence (user finishes a sentence, then there's a beat before they hit the stop shortcut) — the transcription appends invented filler that was never spoken. Generic, plausible-sounding runaway text: "...and then I went this place and that place and it's very important to...". The actual speech is correct; the garbage is at the *tail*. Short clips can show it too, but long ones are worse.

**Root cause:** two faster-whisper defaults, both active in the `main` version of the `model.transcribe()` call ([whisper_server.py](whisper_server.py), the call in `handle_client`):

1. **`condition_on_previous_text=True` (default) — the primary cause.** Whisper transcribes in 30s windows and feeds each window's output back as the *prompt* for the next. Good for cross-window coherence (punctuation, consistent names/terms), but it means one bad/hallucinated phrase seeds the next window and amplifies into a runaway loop. Same knob produces both the benefit and the failure — you can't tune them apart.
2. **No guard against hallucinating over silence, or against n-gram repetition loops.** Trailing room-tone/breath is non-speech audio, and Whisper emits canned filler on non-speech. `vad_filter=True` helps but Silero's defaults don't trim aggressively, and VAD does nothing for cause #1.

**Not the cause (ruled out):** corrupt WAV (`arecord` finalizes the header on SIGTERM; faster-whisper decodes PCM frames via ffmpeg regardless), and stale server/model state (every `transcribe()` call is independent — which is why the user observed that `server-kill` / reloading the model makes no difference; that confirms it's per-call inference params, not accumulated state).

**Fix (on the branch):** the `transcribe()` call now sets

- `condition_on_previous_text=condition_prev` where `condition_prev` reads env `DICTATION_CONDITION_PREV` (default `"0"` → off). Set `DICTATION_CONDITION_PREV=1` to restore the context behavior and A/B the coherence-vs-hallucination tradeoff.
- `hallucination_silence_threshold=2.0` — skip silent gaps >2s instead of inventing over them.
- `no_repeat_ngram_size=3` — block "here and there and here and there" repetition loops.
- explicit `vad_parameters=dict(min_silence_duration_ms=500)`.

The two guards (`hallucination_silence_threshold`, `no_repeat_ngram_size`) stay on regardless of the `DICTATION_CONDITION_PREV` toggle, so even with context re-enabled the branch spirals less than `main`.

**How to test:** `git checkout fix-tail-hallucination` → `./dictate-server.sh restart` (must restart so new params load) → dictate a long passage ending on a hard stop and verify the tail is clean. Revert with `git checkout main` + restart. Requires faster-whisper ≥ 1.0 for these params (machine has 1.2.1).

### Lost long dictations on client timeout (fixed)

**Status:** fixed on `main` (2026-07-09). Requires `./dictate-server.sh restart` to take effect.

**Symptom:** a ~20-min dictation transcribed successfully server-side (143s for one observed 5-min case; long ones take minutes) but `dictate.sh` had a hard-coded `sock.settimeout(120)`. The client timed out, treated it as failure, `rm -f`'d the WAV, never wrote the result file — audio and text both gone. Server log showed `Client handler error: [Errno 32] Broken pipe` right after the successful `Done in …s` line.

**Fix (three layers):**
1. `dictate.sh` computes the socket timeout from the WAV size (`120 + audio_seconds`, S16_LE 16kHz mono = 32000 B/s) — a 30-min recording gets ~32 min.
2. `dictate.sh` rotates `/tmp/dictation_backup_{1,2,3}.wav` (newest = 1) via cp *before* contacting the server, so the raw audio of the last 3 dictations always survives. `cancel` intentionally does not create a backup.
3. `whisper_server.py` writes `/tmp/dictation_result.txt` itself before replying on the socket, and flips state to `result` (only if state is still `transcribing`/`ready`, so it can't stomp a new recording) — so even a dead client leaves the text pasteable via Super+R.

## Environmental gotchas (known)

### Session flipped from Xorg to Wayland on 2026-08-06 (broke Super+R paste)

**Symptom:** dictation and transcription work fine, the text lands on the clipboard and pastes with a manual Ctrl+V — but Super+R stops pasting anything. Nothing in the repo changed.

**Root cause:** the desktop session silently switched from **Xorg to Wayland**. `xdotool` is X11-only: its XTEST keystroke is injected into Xwayland, where it can only be delivered to an X11 window holding X input focus. Once every real application window is Wayland-native there is no such window, so the synthetic Ctrl+V goes nowhere. `xclip` keeps working because mutter bridges the X and Wayland selections in both directions — which is exactly why the failure looks like "copy works, paste doesn't".

**How to confirm the flip and date it:**

```bash
loginctl show-session $(loginctl | awk '/'$USER'/{print $1; exit}') -p Type   # wayland vs x11
ls -la ~/.local/share/xorg/                # Xorg.*.log stops being written when X11 sessions stop
last -F | head                             # X11 sessions show a display (":1"), Wayland ones show tty2
xlsclients                                 # if only gsd-xsettings/ibus-x11/mutter-x11-frames → no X11 app windows
```

On this machine `Xorg.1.log` was last written 2026-08-06 15:28; the 15:31 reboot was the first boot of kernel **7.0.0-28-generic** (installed 07-30, previous boot ran 6.17.0-40), and every session since is Wayland.

**Why it flipped (most likely):** GDM prefers Xorg on NVIDIA via `/usr/lib/udev/rules.d/61-gdm.rules`, but that rule only matches `ACTION=="bind"`. `nvidia-drm` now loads during early boot from the initramfs (`lsinitramfs /boot/initrd.img-$(uname -r) | grep -c nvidia` → 18), so udev never emits the bind event GDM waits on, no `GDM_PREFER_XORG` property is set on the PCI device, and GDM falls back to its Wayland default. Note this is inference — `/var/lib/AccountsService/users/$USER` is root-only, so a login-screen session choice can't be fully ruled out. Both `/usr/share/xsessions/ubuntu.desktop` and `/usr/share/wayland-sessions/ubuntu.desktop` exist, so a saved session named "ubuntu" resolves to whichever GDM currently allows — it can flip with no user action.

**Fix applied:** keep Wayland; move the keystroke into the GNOME extension (planned-work item 4 above). Reverting to Xorg (gear icon at the login screen → "Ubuntu on Xorg") also restores the old behaviour with no code change, but is not what this repo does.

**Latent bug found alongside it:** the X11 path's `xdotool keyup super super_l super_r` was two-thirds dead — `super_l` and `super_r` are not valid keysym names and xdotool skips them with `No such key name`. Only bare `super` resolved (via xdotool's internal alias table → `Super_L`). Now spelled `Super_L Super_R`.

### Suspend/resume kills CUDA without `PreserveVideoMemoryAllocations`
On the proprietary NVIDIA driver, VRAM contents are dropped at suspend by default. After resume, `nvidia-smi` still works (kernel module survived) but any new CUDA compute context fails with `RuntimeError: CUDA failed with error unknown error` at `ctranslate2.models.Whisper(...)` time. This happens whether or not anything was using the GPU at suspend — killing the dictation server before sleeping does **not** prevent it.

**Permanent fix (applied on this machine):** `/etc/modprobe.d/nvidia-power-management.conf` contains `options nvidia NVreg_PreserveVideoMemoryAllocations=1`, then `sudo update-initramfs -u` + reboot. The three units `nvidia-suspend.service`, `nvidia-resume.service`, `nvidia-hibernate.service` were already enabled by the `nvidia-utils-535` package — they perform the VRAM save/restore at sleep/wake, but no-op when the option is `0`. Setting it to `1` activates them. Verify with `cat /proc/driver/nvidia/params | grep Preserve` → should read `PreserveVideoMemoryAllocations: 1`.

**Rescue without reboot** (e.g. on a machine where the option isn't set): `sudo rmmod nvidia_uvm && sudo modprobe nvidia_uvm`.

If a user reports "CUDA broke after suspend/sleep," check `cat /proc/driver/nvidia/params | grep Preserve` first — if it's `0`, the modprobe config either was never written, was written without rebuilding initramfs, or the user hasn't rebooted since writing it.

## Constraints / preferences

- **Speed > accuracy.** Primary complaint is wait time. Don't sacrifice latency for marginal accuracy gains.
- Keep env-var overrides (`DICTATION_MODEL`) — user wants easy A/B.
- Keep the existing UX exactly as-is: shortcuts, state machine, indicator behavior. Only the engine and the clipboard layer should change.
- **Work on a branch** (`gpu-migration`) so `main` keeps working while the user tests. Don't merge until the user confirms it's faster end-to-end.

## Done so far

- Initial commit pushed to GitHub (origin/main)
- Removed unused `nerd-dictation/` upstream copy from the repo
- MIT license, basic `.gitignore`

### 2026-08-13 — Wayland paste fix

Reported symptom: dictation and transcription fine, but Super+R stopped pasting; the text was still reachable with a manual Ctrl+V. Nothing in the repo had changed.

Diagnosis — the session had silently flipped from **Xorg to Wayland on 2026-08-06**, and `xdotool` is X11-only. Full write-up under Environmental gotchas → "Session flipped from Xorg to Wayland". Key evidence: `Xorg.1.log` stops at 2026-08-06 15:28, `last` shows display-named sessions before that date and `tty2` after, `loginctl … -p Type` reports `wayland`, and `xlsclients` lists only `gsd-xsettings` / `ibus-x11` / `mutter-x11-frames` — no X11 application window for the XTEST keystroke to land in. `xclip` kept working throughout because mutter bridges the X and Wayland selections, which is what made the failure look partial.

Changes (commit `77feb4f`):
- `dictate.sh copy` branches on `is_wayland()`; Wayland path prefers `wl-copy`, falls back to `xclip`, writes the new `paste` state, and has a 5s watchdog so the indicator can't strand.
- `extension.js` injects Ctrl+V through a Clutter virtual input device, edge-triggered, disarmed on the first poll after `enable()`, and waits up to 2s for Super to be released first.
- X11 path kept intact; its `keyup` keysyms corrected to `Super_L Super_R`.

`ydotool` was evaluated and rejected — see planned-work item 4 for why.

Also fixed in passing: the deployed clone at `~/.local/share/whisper-dictation` was 3 commits behind and still ran the hard-coded 120s socket timeout, i.e. the long-dictation data-loss bug was live in the copy the shortcuts actually execute even though `main` had been fixed on 2026-07-09. It has been fast-forwarded and the whisper server restarted. See the deploy note in Hardware / environment.

Deployment state at end of session: scripts, extension files and server all updated and enabled; **the running GNOME Shell was still holding the old `extension.js` in memory**, since Wayland can only pick it up on logout/login.
