@echo off
chcp 65001 >nul
title Futsal Tracker
cd /d "%~dp0backend"
where python >nul 2>nul || (
  echo Falta Python. Instalalo desde https://www.python.org/downloads/ marcando "Add python.exe to PATH".
  pause & exit /b 1
)
if not exist .venv (
  echo Primera vez: instalando dependencias, tarda unos minutos...
  python -m venv .venv || (pause & exit /b 1)
  .venv\Scripts\python -m pip install --upgrade pip
  .venv\Scripts\python -m pip install -r requirements.txt || (pause & exit /b 1)
)
.venv\Scripts\python run.py
pause
