# Third-party projects

Nothing below is bundled as a program. Only the YYToolkit patches are included as source.

| Project | License | Used for |
| --- | --- | --- |
| [YYToolkit](https://github.com/AurieFramework/YYToolkit), `legacy` branch | 0BSD | 32-bit GameMaker games. `native/gamemaker/yytk-legacy-patches` holds changed copies of a few of its files, with its license |
| [Cpp2IL](https://github.com/SamboyCoding/Cpp2IL) | MIT | Reading newer Unity IL2CPP games. Downloaded when first needed |
| [Il2CppDumper](https://github.com/Perfare/Il2CppDumper) | MIT | Optional reader for Unity IL2CPP games |
| [AsmJit](https://github.com/asmjit/asmjit) and [AsmTK](https://github.com/asmjit/asmtk) | Zlib | Optional, for Cheat Engine tables that contain scripts |

A built `YYToolkit.dll` also contains MinHook and the Hacker Disassembler Engine (BSD 2-Clause, notices in `YYToolkit/Src/Core/Utils/MH/LICENSE.txt` of the YYToolkit source) and Portable File Dialogs (WTFPL).

If you share compiled builds, include the licenses of the parts you used.
