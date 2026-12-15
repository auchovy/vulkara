@echo off
setlocal
set "VKX_ROOT=%~dp0"
if "%VKX_ROOT:~-1%"=="\" set "VKX_ROOT=%VKX_ROOT:~0,-1%"
if not defined VULKARA_DIR_ROOT set "VULKARA_DIR_ROOT=%VKX_ROOT%"
if not defined VULKARA_SDK_ROOT if exist "%VKX_ROOT%\resources\sdk\sdk.json" set "VULKARA_SDK_ROOT=%VKX_ROOT%\resources\sdk"
if not exist "%VKX_ROOT%\resources\vulkara-cli.exe" (
  echo vkx: cannot find "%VKX_ROOT%\resources\vulkara-cli.exe" 1>&2
  exit /b 127
)
"%VKX_ROOT%\resources\vulkara-cli.exe" vkx %*
exit /b %ERRORLEVEL%
