# Building the helpers

`npm run build` compiles everything into `trainer-runtime/`. If one helper cannot be built, the others still are, and the failed ones are named at the end. Build a single one with `npm run build -- <name>`.

| Name | Needs |
| --- | --- |
| `unity`, `unreal`, `gamemaker`, `lua`, `ruby`, `ags` | Visual Studio C++ tools and the Windows SDK |
| `screen-text` | The Windows SDK and the .NET Framework 4.7 or newer developer pack |
| `creation` | The C++ tools and the SDK, plus the .NET Framework 4.7 or newer developer pack |
| `dotnet` | The C++ tools and the SDK, plus the .NET SDK and the .NET 6 runtime |
| `java` | A JDK 9 or newer, with `JAVA_HOME` set |
| `ce-asm` | The AsmJit and AsmTK sources, see below |
| `lua-mem`, `clickteam`, `flash`, `source`, `re-engine`, `scan`, `macro`, `ce-table`, `portable-numeric` | Nothing extra: they use the C# compiler that comes with Windows |

Visual Studio (or its Build Tools) and the SDK are found automatically. `gamemaker`, `dotnet`, `ruby` and `ags` also build `lua`, because they share its loader. `ce-asm` is optional and skipped until its sources are there.

## Optional parts

**AsmJit and AsmTK** (Cheat Engine tables with scripts). Put the sources here:

- `work/vendor/asmjit-c878-src/asmjit-c87860217e43`: AsmJit at commit `c87860217e43`
- `work/vendor/asmtk-src/asmtk-master`: a matching AsmTK

**Il2CppDumper** (Unity IL2CPP). Put `Il2CppDumper.exe` and its `config.json` in `trainer-runtime/tools/Il2CppDumper/`. Without it, Cpp2IL or the running game is used.

**32-bit GameMaker games.** Get the YYToolkit `legacy` branch at commit `a5f2ad34`, apply `native/gamemaker/yytk-legacy-patches` and build `YYToolkit.dll`. Set `YYTK_SRC` to that folder and run `native/gamemaker/build-plugin.cmd`, which makes `CheeseDigg.dll`. Then build the launcher in an "x86 Native Tools" prompt:

```bat
cl /EHsc /O2 /MT native\gamemaker\launcher\CheeseDiggLauncher.cpp /Fe:trainer-runtime\gamemaker\x86\CheeseDiggLauncher.exe
```

`trainer-runtime/gamemaker/x86/` needs `YYToolkit.dll`, `CheeseDigg.dll` and `CheeseDiggLauncher.exe`.

## Tests

`npm test` runs everything. The Ren'Py test needs Python 3 and is skipped without it. Four Cheat Engine table tests are skipped unless `ce-asm` is built and you have run `node scripts/build-ce-table-fixture.cjs`, which makes their small test program. The Unreal helper also tests itself against a simulated game each time it is built.
