@echo off
cd /d "%~dp0"
echo PaperCheck local demo - keep this window open.
echo Wait for backend startup, then visit http://127.0.0.1:5191/
node demo.mjs
if errorlevel 1 pause
