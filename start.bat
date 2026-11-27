@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 唬牌 服务器...
start "" http://localhost:3000
node server/server.js
pause
