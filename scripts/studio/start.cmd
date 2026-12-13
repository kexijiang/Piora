@echo off
setlocal
pushd "%~dp0..\.." || exit /b 1
if defined NVM_HOME if exist "%NVM_HOME%\v22.19.0\node.exe" set "PATH=%NVM_HOME%\v22.19.0;%PATH%"
node scripts/studio/development.mjs %*
set "result=%ERRORLEVEL%"
popd
if not "%result%"=="0" pause
exit /b %result%
