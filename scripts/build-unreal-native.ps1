# Builds the generic Unreal trainer bridge (one program for every Unreal game) and runs its self-test against a
# simulated Unreal game:  powershell -ExecutionPolicy Bypass -File scripts\build-unreal-native.ps1
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$csc='C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$work=Join-Path $projectRoot 'work/unreal-native'
New-Item -ItemType Directory -Force -Path $work | Out-Null
Push-Location $projectRoot
try {
 & $csc /nologo /unsafe /platform:x64 /r:System.Web.Extensions.dll "/out:$work\UnrealSimTest.exe" /main:UnrealSimTest native\UnrealGenericBridge.cs native\UnrealCall.cs native\Unreal3.cs native\UnrealSimTest.cs
 if($LASTEXITCODE -ne 0){throw 'Unreal self-test did not compile'}
 & "$work\UnrealSimTest.exe"
 if($LASTEXITCODE -ne 0){throw 'Unreal self-test failed; the bridge was not built'}
 & $csc /nologo /unsafe /platform:x64 /r:System.Web.Extensions.dll /out:trainer-runtime\UnrealGenericBridge.exe native\UnrealGenericBridge.cs native\UnrealCall.cs native\Unreal3.cs
 if($LASTEXITCODE -ne 0){throw 'Unreal bridge did not compile'}
 # game actions (v0.10.612): the small game-thread helper the bridge loads into the game only to run one game function
 $msvc=node (Join-Path $PSScriptRoot 'toolchain.cjs') msvc;$sdk=node (Join-Path $PSScriptRoot 'toolchain.cjs') sdkLib;$vs=node (Join-Path $PSScriptRoot 'toolchain.cjs') vs
 $cl="$msvc\bin\Hostx64\x64\cl.exe";$sdkLib="$sdk\um\x64"
 & $cl /nologo /LD /GS- /O1 "/Fo$work\UnrealGameThread.obj" native\UnrealGameThread.cpp /link /NODEFAULTLIB /ENTRY:DllMain "/LIBPATH:$sdkLib" kernel32.lib user32.lib /OUT:trainer-runtime\UnrealGameThread.dll "/IMPLIB:$work\UnrealGameThread.lib"
 if($LASTEXITCODE -ne 0){throw 'Unreal game-thread helper did not compile'}
 # v0.10.693: the same helper for 32-bit Unreal Engine 3 games, plus the tiny 32-bit program that connects it (a 64-bit
 # bridge cannot load a 32-bit DLL to connect its hook)
 New-Item -ItemType Directory -Force trainer-runtime\x86 | Out-Null
 $cl86="$msvc\bin\Hostx64\x86\cl.exe";$sdkLib86="$sdk\um\x86"
 & $cl86 /nologo /LD /GS- /O1 "/Fo$work\UnrealGameThread86.obj" native\UnrealGameThread.cpp /link /NODEFAULTLIB /ENTRY:DllMain /SAFESEH:NO "/LIBPATH:$sdkLib86" kernel32.lib user32.lib /EXPORT:CheeseDiggUnrealHook=_CheeseDiggUnrealHook@12 /OUT:trainer-runtime\x86\UnrealGameThread.dll "/IMPLIB:$work\UnrealGameThread86.lib"
 if($LASTEXITCODE -ne 0){throw '32-bit Unreal game-thread helper did not compile'}
 cmd /c "call `"$vs\VC\Auxiliary\Build\vcvars32.bat`" >nul && cl /nologo /O1 /MT /EHsc /Fo`"$work\UnrealHook32.obj`" native\UnrealHook32.cpp /link user32.lib /OUT:trainer-runtime\UnrealHook32.exe"
 if($LASTEXITCODE -ne 0){throw '32-bit hook helper did not compile'}
} finally { Pop-Location }
Write-Host 'Unreal trainer built: trainer-runtime\UnrealGenericBridge.exe'
