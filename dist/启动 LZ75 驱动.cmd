@echo off
chcp 65001 >nul
setlocal
set "HTML=%~dp0LZ75-Driver-Portable.html"
set "BROWSER="
for %%B in ("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe") do (
  if not defined BROWSER if exist %%B set "BROWSER=%%~B"
)
if not defined BROWSER (
  echo 未找到 Edge 或 Chrome，将用系统默认浏览器打开...
  start "" "%HTML%"
  exit /b 0
)
set "URL=file:///%HTML:\=/%"
start "" "%BROWSER%" --app="%URL%" --window-size=1440,980
exit /b 0
