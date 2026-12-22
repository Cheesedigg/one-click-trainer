@echo off
rem Builds the CheeseDigg GameMaker bridge plugin (32-bit) into trainer-runtime\gamemaker\x86\CheeseDigg.dll.
rem Needs MSVC (VS Build Tools, x86) and the patched YYToolkit Legacy source (legacy branch a5f2ad34 + our patches).
for /f "usebackq delims=" %%i in (`node "%~dp0..\..\scripts\toolchain.cjs" vs`) do set VSDIR=%%i
call "%VSDIR%\VC\Auxiliary\Build\vcvars32.bat" >nul || exit /b 1
rem YYTK_SRC = your copy of the YYToolkit "legacy" branch (commit a5f2ad34) with native\gamemaker\yytk-legacy-patches applied
if "%YYTK_SRC%"=="" (echo Set YYTK_SRC to the YYToolkit source folder first & exit /b 1)
set SDK=%YYTK_SRC%\YYToolkit\Src\Core
set ROOT=%~dp0..\..
set OUT=%ROOT%\work\gamemaker-plugin
if not exist "%OUT%" mkdir "%OUT%"
if not exist "%ROOT%\trainer-runtime\gamemaker\x86" mkdir "%ROOT%\trainer-runtime\gamemaker\x86"
cd /d "%OUT%"
cl /nologo /LD /EHsc /std:c++17 /O2 /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /I"%SDK%" ^
  "%ROOT%\native\gamemaker\legacy-plugin\CheeseDiggLegacy.cpp" ^
  "%SDK%\SDK\Plugins\API Definitions\APIDefs.cpp" ^
  "%SDK%\SDK\Plugins\Plugins.cpp" ^
  "%SDK%\SDK\Structures\Documented\CDynamicArray\CDynamicArray.cpp" ^
  "%SDK%\SDK\Structures\Documented\RefThing\RefThing.cpp" ^
  "%SDK%\SDK\Structures\Documented\YYRValue\YYRValue.cpp" ^
  /Fe:CheeseDigg.dll /link ws2_32.lib user32.lib || exit /b 1
copy /y CheeseDigg.dll "%ROOT%\trainer-runtime\gamemaker\x86\CheeseDigg.dll" >nul || exit /b 1
echo Built trainer-runtime\gamemaker\x86\CheeseDigg.dll
