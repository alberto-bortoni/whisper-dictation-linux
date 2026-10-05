#!/usr/bin/env python3
"""
whisper_server.py — Persistent Whisper Model Server

Keeps the Whisper model loaded in memory and listens on a Unix socket
for transcription requests. Eliminates ~2-7s model loading per dictation.
"""

import argparse
import json
import os
import signal
import socket
import sys
import threading
import time

try:
    import ctypes
    libc = ctypes.CDLL("libc.so.6")
    libc.prctl(15, b"whisper-dictd", 0, 0, 0)
except Exception:
    pass

SOCKET_PATH = "/tmp/whisper_dictation.sock"
PID_FILE = "/tmp/whisper_server.pid"
LOG_FILE = "/tmp/whisper_server.log"
STATE_FILE = "/tmp/dictation_state"
RESULT_FILE = "/tmp/dictation_result.txt"

# Languages "auto" mode may choose between. Whisper's own detector ranks ~100
# languages and can land on a neighbour (Spanish → Portuguese/Galician), so we
# only take the most probable language out of this set.
AUTO_LANGUAGES = [
    l.strip() for l in os.environ.get("DICTATION_AUTO_LANGS", "en,es").split(",") if l.strip()
]


def log(msg):
    timestamp = time.strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{timestamp}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")
    except Exception:
        pass


def write_state(state):
    try:
        with open(STATE_FILE, "w") as f:
            f.write(state)
    except Exception:
        pass


def cleanup_files():
    for f in [SOCKET_PATH, PID_FILE]:
        try:
            os.unlink(f)
        except FileNotFoundError:
            pass


def pick_language(model, audio):
    """Detect the spoken language, restricted to AUTO_LANGUAGES."""
    try:
        _, _, all_probs = model.detect_language(audio=audio, vad_filter=True)
    except Exception as e:
        # e.g. VAD found no speech at all; transcribe() will cope with that.
        log(f"Language detection failed ({e}), using {AUTO_LANGUAGES[0]}")
        return AUTO_LANGUAGES[0]
    probs = dict(all_probs)
    language = max(AUTO_LANGUAGES, key=lambda l: probs.get(l, 0.0))
    log("Detected: " + ", ".join(f"{l}={probs.get(l, 0.0):.2f}" for l in AUTO_LANGUAGES)
        + f" → {language}")
    return language


def handle_client(conn, model, model_name_str):
    try:
        data = b""
        while True:
            chunk = conn.recv(4096)
            if not chunk:
                break
            data += chunk
            try:
                json.loads(data.decode("utf-8"))
                break
            except json.JSONDecodeError:
                continue

        if not data:
            return

        request = json.loads(data.decode("utf-8"))
        command = request.get("command", "transcribe")

        if command == "ping":
            response = {"status": "ok", "model": model_name_str}
            conn.sendall(json.dumps(response).encode("utf-8"))
            return

        if command == "transcribe":
            audio_path = request.get("audio_path", "")
            language = request.get("language", "en")

            if not audio_path or not os.path.exists(audio_path):
                response = {"status": "error", "message": f"File not found: {audio_path}"}
                conn.sendall(json.dumps(response).encode("utf-8"))
                return

            write_state("transcribing")
            log(f"Transcribing: {audio_path} (lang={language})")
            t0 = time.time()

            try:
                from faster_whisper import decode_audio
                audio = decode_audio(audio_path)
                if language == "auto":
                    language = pick_language(model, audio)
                segments, _ = model.transcribe(
                    audio,
                    language=language,
                    vad_filter=True,
                    beam_size=5,
                )
                text = "".join(seg.text for seg in segments).strip()
                elapsed = time.time() - t0
                log(f"Done in {elapsed:.1f}s: \"{text[:60]}\"")

                # Persist the result server-side BEFORE replying: if the
                # client timed out and hung up, the text still lands on disk
                # and Super+R can paste it once we flip the state to "result".
                if text:
                    try:
                        with open(RESULT_FILE, "w") as f:
                            f.write(text + "\n")
                        # Don't stomp the state if the user already started
                        # a new recording while this one was finishing.
                        with open(STATE_FILE) as f:
                            current = f.read().strip()
                        if current in ("transcribing", "ready"):
                            write_state("result")
                    except Exception as e:
                        log(f"Failed to write result file: {e}")

                response = {
                    "status": "ok",
                    "text": text,
                    "language": language,
                    "elapsed": round(elapsed, 2),
                }
            except Exception as e:
                log(f"Transcription error: {e}")
                response = {"status": "error", "message": str(e)}

            conn.sendall(json.dumps(response).encode("utf-8"))

    except Exception as e:
        log(f"Client handler error: {e}")
        try:
            conn.sendall(json.dumps({"status": "error", "message": str(e)}).encode("utf-8"))
        except Exception:
            pass
    finally:
        conn.close()


def run_server(model_name_arg):
    cleanup_files()

    log(f"Loading whisper model '{model_name_arg}'...")
    write_state("loading")
    t0 = time.time()

    from faster_whisper import WhisperModel
    device = os.environ.get("DICTATION_DEVICE", "cuda")
    compute_type = os.environ.get("DICTATION_COMPUTE_TYPE", "float16" if device == "cuda" else "int8")
    local_only = os.environ.get("DICTATION_LOCAL_ONLY", "1") == "1"
    model = WhisperModel(
        model_name_arg, device=device, compute_type=compute_type, local_files_only=local_only
    )
    load_time = time.time() - t0
    log(f"Model loaded in {load_time:.1f}s on {device}/{compute_type} — server ready!")
    write_state("ready")

    with open(PID_FILE, "w") as f:
        f.write(str(os.getpid()))

    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET_PATH)
    os.chmod(SOCKET_PATH, 0o666)
    server.listen(5)
    server.settimeout(1.0)

    shutdown_event = threading.Event()

    def handle_signal(signum, frame):
        log("Shutdown signal received")
        shutdown_event.set()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    log(f"Listening on {SOCKET_PATH}")

    try:
        while not shutdown_event.is_set():
            try:
                conn, _ = server.accept()
                t = threading.Thread(
                    target=handle_client,
                    args=(conn, model, model_name_arg),
                    daemon=True,
                )
                t.start()
            except socket.timeout:
                continue
    finally:
        log("Shutting down...")
        server.close()
        cleanup_files()
        write_state("off")
        log("Server stopped")


def main():
    parser = argparse.ArgumentParser(description="Persistent Whisper server")
    parser.add_argument("--model", default="mobiuslabsgmbh/faster-whisper-large-v3-turbo")
    parser.add_argument("--stop", action="store_true")
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()

    if args.stop:
        if os.path.exists(PID_FILE):
            try:
                with open(PID_FILE) as f:
                    pid = int(f.read().strip())
                os.kill(pid, signal.SIGTERM)
                print(f"Stopped (PID {pid})")
            except ProcessLookupError:
                print("Not running (stale PID)")
            finally:
                cleanup_files()
                write_state("off")
        else:
            print("Not running")
        return

    if args.status:
        if os.path.exists(PID_FILE):
            with open(PID_FILE) as f:
                pid = f.read().strip()
            try:
                os.kill(int(pid), 0)
                print(f"Running (PID {pid})")
            except ProcessLookupError:
                print("Not running (stale PID)")
                cleanup_files()
        else:
            print("Not running")
        return

    run_server(args.model)


if __name__ == "__main__":
    main()
