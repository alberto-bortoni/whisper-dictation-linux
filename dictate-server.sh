#!/bin/bash
###############################################################################
# dictate-server.sh — Manage the persistent Whisper server
#
# Usage:
#   dictate-server.sh start    # Start server (default: small model)
#   dictate-server.sh stop     # Stop server, free RAM
#   dictate-server.sh restart  # Restart
#   dictate-server.sh status   # Check status
###############################################################################

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONDA_SETUP="/home/abortoni/anaconda3/etc/profile.d/conda.sh"
CONDA_ENV="whisper"
MODEL="${DICTATION_MODEL:-mobiuslabsgmbh/faster-whisper-large-v3-turbo}"
PID_FILE="/tmp/whisper_server.pid"
LOG_FILE="/tmp/whisper_server.log"
STATE_FILE="/tmp/dictation_state"

start_server() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            echo "Already running (PID $PID)"
            return 0
        else
            rm -f "$PID_FILE" /tmp/whisper_dictation.sock
        fi
    fi

    echo "Starting whisper server (model: $MODEL)..."

    bash -c "
        source '$CONDA_SETUP' && conda activate '$CONDA_ENV'
        python3 '$SCRIPT_DIR/whisper_server.py' --model '$MODEL'
    " >> "$LOG_FILE" 2>&1 &
    disown $!

    echo -n "Loading model"
    for i in $(seq 1 60); do
        if [ -S /tmp/whisper_dictation.sock ]; then
            echo ""
            echo "Ready! (PID $(cat "$PID_FILE" 2>/dev/null))"
            return 0
        fi
        echo -n "."
        sleep 0.5
    done
    echo ""
    echo "Timed out. Check $LOG_FILE"
    return 1
}

stop_server() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            kill "$PID"
            echo "Stopped (PID $PID)"
        else
            echo "Not running (stale PID)"
        fi
        rm -f "$PID_FILE" /tmp/whisper_dictation.sock
    elif pgrep -f "whisper_server.py" >/dev/null 2>&1; then
        pkill -f "whisper_server.py"
        echo "Stopped (found by name)"
        rm -f /tmp/whisper_dictation.sock
    else
        echo "Not running"
    fi
    echo "off" > "$STATE_FILE"
}

status_server() {
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE")
        if kill -0 "$PID" 2>/dev/null; then
            MEM=$(ps -o rss= -p "$PID" 2>/dev/null | awk '{printf "%.0f", $1/1024}')
            echo "Running (PID $PID, ~${MEM}MB RAM)"
            return 0
        else
            echo "Not running (stale PID)"
            rm -f "$PID_FILE" /tmp/whisper_dictation.sock
            return 1
        fi
    else
        echo "Not running"
        return 1
    fi
}

case "${1:-status}" in
    start)   start_server ;;
    stop)    stop_server ;;
    restart) stop_server; sleep 1; start_server ;;
    status)  status_server ;;
    *)       echo "Usage: $0 {start|stop|restart|status}"; exit 1 ;;
esac
