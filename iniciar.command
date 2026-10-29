#!/bin/bash
# Mac: doble clic. Linux: ./iniciar.command
cd "$(dirname "$0")/backend" || exit 1
PY=$(command -v python3 || command -v python)
if [ -z "$PY" ]; then
  echo "Falta Python 3. Instálalo desde https://www.python.org/downloads/"; read -r; exit 1
fi
if [ ! -d .venv ]; then
  echo "Primera vez: instalando dependencias, tarda unos minutos..."
  "$PY" -m venv .venv && .venv/bin/python -m pip install --upgrade pip && \
    .venv/bin/python -m pip install -r requirements.txt || { echo "Error instalando"; read -r; exit 1; }
fi
exec .venv/bin/python run.py
