@echo off
rem Open the minutes maker (Windows). Keep this file ASCII with CRLF line ends.
rem It only finds Python and runs launch.py (the updated copy, if there is one).
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
if "%GIJIROKU_HOME%"=="" set "GIJIROKU_HOME=%USERPROFILE%\ShamisenGijiroku"
set "PY="
for %%v in (3.13 3.12 3.11 3.10) do (
  if not defined PY py -%%v -c "1" >nul 2>nul && set "PY=py -%%v"
)
if not defined PY (
  echo Python 3.13 is required: https://www.python.org/downloads/
  goto stop
)
set "CODE="
if exist "%GIJIROKU_HOME%\app\current.txt" set /p CODE=<"%GIJIROKU_HOME%\app\current.txt"
if defined CODE if exist "%GIJIROKU_HOME%\app\versions\%CODE%\tools\gijiroku\launch.py" cd /d "%GIJIROKU_HOME%\app\versions\%CODE%\tools\gijiroku"
%PY% launch.py || goto stop
exit /b 0
:stop
echo.
pause
exit /b 1
