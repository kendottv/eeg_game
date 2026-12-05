@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 請用 Chrome 或 Edge。不要關這個視窗。
echo 施測頁：http://127.0.0.1:8765/index.html
echo.
start "" "http://127.0.0.1:8765/index.html"
py -3 -m http.server 8765 2>nul
if %errorlevel%==0 goto :eof
python -m http.server 8765 2>nul
if %errorlevel%==0 goto :eof
echo 找不到 Python。請先安裝 Python，或在這個資料夾執行：
echo   python -m http.server 8765
pause
