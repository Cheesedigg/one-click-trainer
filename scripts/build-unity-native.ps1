# Builds the generic Unity trainer (one helper for every Unity game sent from Research). Run once, and again
# whenever native/UnityGeneric* changes:  powershell -ExecutionPolicy Bypass -File scripts\build-unity-native.ps1
$ErrorActionPreference='Stop'
$projectRoot=Split-Path $PSScriptRoot -Parent
$buildDir=Join-Path $projectRoot 'work/unity-native'
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
$compiler=(node (Join-Path $PSScriptRoot 'toolchain.cjs') msvc)+'/bin/Hostx64/x64/cl.exe'
$sdkLib=(node (Join-Path $PSScriptRoot 'toolchain.cjs') sdkLib)+'/um/x64'
$hashInput=[IO.File]::ReadAllBytes((Join-Path $projectRoot 'native/UnityGenericCommands.cpp'))
$hashEngine=[Security.Cryptography.SHA256]::Create()
try {$sourceHash=([BitConverter]::ToString($hashEngine.ComputeHash($hashInput))).Replace('-','').ToLower().Substring(0,12)} finally {$hashEngine.Dispose()}
$dllName="UnityGenericCommands-$sourceHash.dll"
& $compiler /nologo /LD /GS- /O1 "/Fo$buildDir/UnityGenericCommands.obj" "$projectRoot/native/UnityGenericCommands.cpp" /link /NODEFAULTLIB /ENTRY:DllMain "/LIBPATH:$sdkLib" kernel32.lib user32.lib "/OUT:$projectRoot/trainer-runtime/$dllName" "/IMPLIB:$buildDir/UnityGenericCommands.lib"
if($LASTEXITCODE -ne 0){throw 'Unity helper did not compile'}
[IO.File]::WriteAllText("$projectRoot/trainer-runtime/UnityGenericCommands.name",$dllName)
Push-Location $projectRoot
try { & 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe' /nologo /platform:x64 /r:System.Web.Extensions.dll /out:trainer-runtime\UnityGenericBridge.exe native\UnityGenericBridge.cs } finally { Pop-Location }
if($LASTEXITCODE -ne 0){throw 'Unity bridge did not compile'}
# Older helper builds are not used any more.
Get-ChildItem "$projectRoot/trainer-runtime" -Filter 'UnityGenericCommands-*.dll' | Where-Object {$_.Name -ne $dllName} | ForEach-Object { try { Remove-Item $_.FullName -ErrorAction Stop } catch {} }
# 32-bit Unity games (some GOG and older builds): the same helper and bridge built for x86, in trainer-runtime\x86.
# A 64-bit hook DLL cannot load into a 32-bit game, so these are picked automatically for 32-bit game programs.
# x86 needs the static runtime only for SEH and 64-bit integer helpers; the entry point is still DllMain (no CRT start-up).
$x86Dir=Join-Path $projectRoot 'trainer-runtime/x86'
New-Item -ItemType Directory -Force -Path $x86Dir,"$buildDir/x86" | Out-Null
$compiler86=$compiler -replace '[\\/]x64[\\/]cl\.exe$','/x86/cl.exe'
$msvcRoot=Split-Path (Split-Path (Split-Path (Split-Path $compiler86 -Parent) -Parent) -Parent) -Parent
$sdkLib86=$sdkLib -replace '[\\/]x64$','/x86';$ucrtLib86=$sdkLib86 -replace '[\\/]um[\\/]','/ucrt/'
& $compiler86 /nologo /LD /GS- /O1 "/Fo$buildDir/x86/UnityGenericCommands.obj" "$projectRoot/native/UnityGenericCommands.cpp" /link /NODEFAULTLIB /ENTRY:DllMain "/LIBPATH:$sdkLib86" "/LIBPATH:$ucrtLib86" "/LIBPATH:$msvcRoot/lib/x86" kernel32.lib user32.lib libcmt.lib libvcruntime.lib libucrt.lib "/EXPORT:CheeseDiggUnityHook=_CheeseDiggUnityHook@12" "/OUT:$x86Dir/$dllName" "/IMPLIB:$buildDir/x86/UnityGenericCommands.lib"
if($LASTEXITCODE -ne 0){throw '32-bit Unity helper did not compile'}
[IO.File]::WriteAllText("$x86Dir/UnityGenericCommands.name",$dllName)
Push-Location $projectRoot
try { & 'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe' /nologo /platform:x86 /r:System.Web.Extensions.dll /out:trainer-runtime\x86\UnityGenericBridge.exe native\UnityGenericBridge.cs } finally { Pop-Location }
if($LASTEXITCODE -ne 0){throw '32-bit Unity bridge did not compile'}
Get-ChildItem $x86Dir -Filter 'UnityGenericCommands-*.dll' | Where-Object {$_.Name -ne $dllName} | ForEach-Object { try { Remove-Item $_.FullName -ErrorAction Stop } catch {} }
Write-Host "Unity trainer built: trainer-runtime\$dllName + UnityGenericBridge.exe (64-bit) and trainer-runtime\x86 (32-bit)"
