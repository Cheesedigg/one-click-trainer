@echo off
rem Builds CheeseDigg's OWN GameMaker bridge (own code only, no third-party toolkit).
rem Output: trainer-runtime\gamemaker\own\x64\CheeseDiggGM-<hash>.dll (+ current.txt naming it). A running game keeps the
rem DLL it already loaded, so each build gets its own file name (like the Lua bridge).
setlocal
set ROOT=%~dp0..\..
set OUT=%ROOT%\work\gamemaker-own
if not exist "%OUT%\x64" mkdir "%OUT%\x64"
for /f "usebackq delims=" %%i in (`node "%~dp0..\..\scripts\toolchain.cjs" vs`) do set VSDIR=%%i
call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul || exit /b 1
cd /d "%OUT%\x64"
cl /nologo /LD /EHsc /std:c++17 /O2 /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /DCHEESEDIGG_OWN ^
  "%ROOT%\native\gamemaker\legacy-plugin\CheeseDiggLegacy.cpp" ^
  /Fe:CheeseDiggGM.dll /link ws2_32.lib user32.lib || exit /b 1
echo Built work\gamemaker-own\x64\CheeseDiggGM.dll
