@echo off
setlocal
set "REPO_ROOT=%~dp0.."
cd /d "%REPO_ROOT%"
if not exist "logs" mkdir "logs"
echo [%date% %time%] Starting PoE 2 Currency Exchange Scanner... >> "logs\server.log"
node "apps\server\dist\index.js" >> "logs\server.log" 2>&1
