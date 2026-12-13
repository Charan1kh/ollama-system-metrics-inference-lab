#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v python3 &> /dev/null; then
    echo "[ERROR] python3 is required. Please install Python 3.8+."
    exit 1
fi

# Create a lightweight local venv if psutil isn't available globally
if ! python3 -c "import psutil" &> /dev/null; then
    echo "Setting up local virtual environment for psutil..."
    python3 -m venv .venv
    source .venv/bin/activate
    pip install --quiet psutil
fi

# Open default browser cross-platform
if command -v open &> /dev/null; then
    open "http://127.0.0.1:8080/index.html" &
elif command -v xdg-open &> /dev/null; then
    xdg-open "http://127.0.0.1:8080/index.html" &
fi

python3 collector.py