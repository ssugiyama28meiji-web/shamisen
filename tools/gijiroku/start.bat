@echo off
rem Open the minutes maker (Windows). Keep this file ASCII with CRLF line ends.
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
if "%GIJIROKU_HOME%"=="" set "GIJIROKU_HOME=%USERPROFILE%\ShamisenGijiroku"
set "APP=%GIJIROKU_HOME%\app"
set "PY="
for %%v in (3.13 3.12 3.11 3.10) do (
  if not defined PY py -%%v -c "1" >nul 2>nul && set "PY=py -%%v"
)
if not defined PY (
  echo Python 3.13 is required: https://www.python.org/downloads/
  goto stop
)
if not exist "%APP%" mkdir "%APP%"
fc /b requirements.txt "%APP%\installed.txt" >nul 2>nul
if errorlevel 1 (
  echo Installing. This happens only the first time...
  %PY% -m venv "%APP%\venv" || goto stop
  "%APP%\venv\Scripts\python.exe" -m pip install -q --disable-pip-version-check -r requirements.txt || goto stop
  copy /y requirements.txt "%APP%\installed.txt" >nul
)
"%APP%\venv\Scripts\python.exe" setup_models.py || goto stop
"%APP%\venv\Scripts\python.exe" app.py || goto stop
exit /b 0
:stop
echo.
pause
exit /b 1
