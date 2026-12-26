#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3.9 or newer is required. Install Python from https://www.python.org/downloads/macos/ and open this file again."
  read -r -p "Press Return to close." answer
  exit 1
fi
if python3 ./server.py; then
  exit 0
else
  status=$?
  read -r -p "Press Return to close." answer
  exit "$status"
fi
