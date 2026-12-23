<p align="center">
  <img src=".github/banner.png" alt="one-click-trainer: one-click cheats for single-player PC games" width="100%">
</p>

# one-click-trainer

**One-click cheats for single-player PC games.**

[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE) ![Windows](https://img.shields.io/badge/platform-Windows-blue.svg) ![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)

Point it at a single-player PC game and it works out the engine, finds values like health, money and speed, and turns them into cheats ("tricks" in this project) you can switch on and off, like a game trainer. It works per **game engine**, not per game. The one exception is a short list of Bethesda games.

This is the technology behind CheeseDigg, a Windows game trainer app. The app is discontinued. The engine is free to use, change and build on.

**Single-player only.** Games with known anti-cheat files, well-known online games, and Steam games without a single-player mode are refused. The check cannot catch every online game, so never use this in one. Please keep the check in your forks.

## Engines

| Engine | How tricks work |
| --- | --- |
| Unity (Mono and IL2CPP) | Reads the game's code files, then holds values by class and field name from the game's own thread |
| Unreal Engine 3, 4 and 5 | Finds the engine's object and name tables in the running game |
| Godot 3 and 4 | Small bridge script loaded when the game starts |
| GameMaker | Own bridge for 64-bit games, and a save editor |
| Lua (LÖVE and games with a Lua DLL or built-in Lua) | Bridge inside the game, or read from outside |
| .NET, Java | Bridge loaded into the runtime |
| RPG Maker (XP to MZ), Ren'Py, Construct | The game's own scripting |
| Source | The game's own console commands |
| Creation Engine | Console commands, for Skyrim Special Edition, Fallout 3, Fallout: New Vegas, Fallout 4, Starfield and Oblivion (untested) |
| RE Engine, Clickteam, Flash, Adventure Game Studio | Read from the running game |
| Cheat Engine tables (`.CT`) | Values are imported. Scripts only if you allow them, see [Good to know](#good-to-know) |

Not every game on an engine will work.

## Setup

You need Windows 10 or 11, Node.js 22 or newer, and Visual Studio (or its Build Tools) with the C++ tools. Java games also need a JDK, and .NET games the .NET SDK with the .NET 6 runtime. No compiled programs are included, apart from two tiny test files, so you build them from the source once:

```sh
git clone https://github.com/Cheesedigg/one-click-trainer.git
cd one-click-trainer
npm run build
npm test
```

A "Not built" line for an engine you don't use is fine. You can also build one at a time, for example `npm run build -- unity`. See [docs/BUILDING.md](docs/BUILDING.md) for what each one needs.

## Command line

```sh
node cli.cjs games                                  # installed games
node cli.cjs supports "D:\Games\My Game"            # can it be built?
node cli.cjs build "D:\Games\My Game"               # find tricks
node cli.cjs one-click "D:\Games\My Game"           # build, start the game, check every trick
node cli.cjs list                                   # your builds
node cli.cjs tricks my-123456                       # the tricks in a build
node cli.cjs check my-123456                        # check a build again
node cli.cjs play my-123456                         # switch tricks on and off
node cli.cjs import-table "D:\Games\My Game" t.CT   # make a build from a Cheat Engine table
```

`one-click` is the best start. Lua, .NET, Java, GameMaker, RPG Maker XP/VX/VX Ace, Construct, Clickteam, Flash, Adventure Game Studio and RE Engine games only show their tricks while you play, so `build` alone finds none for them. A few Unity games are started once during `build`, because their files can't be read.

Inside `play`, type `on walk-speed 2`, `off walk-speed`, `status` or `quit`. Quitting puts every held value back. One-time tricks stay, such as adding gold in a Bethesda game.

`check` and `one-click` test tricks with your character. It may walk, jump, sprint, fire its weapon, fall a short way or take a small hit. Load a save you don't mind testing in, stay away from friendly characters, and keep your hands off the keyboard.

### Before you play

| Game | What to do before `play` or `check` |
| --- | --- |
| Unity, Unreal, Cheat Engine tables | Start the game and load your save |
| Ren'Py, RPG Maker MV/MZ, Construct, Java, .NET 5 and newer, Godot | Close the game. The tool starts it |
| GameMaker save editor | Keep the game closed |
| Everything else | Either way works |

## In your own code

```js
const { create } = require('./index.cjs');

const engine = create({ profile: 'C:\\my-builds' });
const { id } = await engine.build({ folder: 'D:\\Games\\My Game' });

const trainer = await engine.openTrainer(id);   // see "Before you play"
await trainer.set('walk-speed', true, 2);
await trainer.close();                          // puts held values back
```

## Where things are

| Folder | What it does |
| --- | --- |
| `engine/` | The builder and one adapter per game engine |
| `readers/` | Read a game's files to find its engine, classes and fields |
| `rules/` | Decide which values make good tricks |
| `native/` | C#, C++, Java, Lua and Ruby helpers that talk to the running game |
| `lib/`, `cli.cjs`, `index.cjs` | The library and the command line tool |

## Good to know

- **Cheat Engine tables and build files:** a table with scripts adds its author's code to the running game, and that code can do anything your Windows account can. Scripts are left out unless you add `--allow-code`. Only allow scripts from tables you trust, and only use build files from people you trust.
- **Antivirus:** programs that read another program's memory are often flagged. That is one reason only source code is published here.
- **Saves:** back them up first. A changed value can end up in your save.
- **Your files:** builds, and backups made by the GameMaker save editor, are kept in `%APPDATA%\cheesedigg-engine`. Set `CHEESEDIGG_DATA` to use another folder. Godot and 32-bit GameMaker games also get two small files in the game's own folder, so run `node cli.cjs remove <build id>` before you delete this tool.
- **Network:** it asks Steam's store page whether a Steam game is single-player, and downloads [Cpp2IL](https://github.com/SamboyCoding/Cpp2IL) (checked by SHA-256) the first time a Unity IL2CPP game needs it. Nothing about you is uploaded. Set `CHEESEDIGG_OFFLINE=1` to stop the Cpp2IL download.
- **Debugging port:** RPG Maker MV/MZ and Construct games are started with their built-in debugging port open, on this PC only, until you close the game. It has no password, so other programs on the PC could use it.
- **Support:** this is shared as it is. Issues and pull requests may not get an answer, so feel free to fork it.

## Made by

[CheeseDigg](https://github.com/Cheesedigg), built together with [Claude](https://claude.com/claude-code) by Anthropic.

## License

[MIT](LICENSE). Other projects it builds on are listed in [THIRD-PARTY.md](THIRD-PARTY.md). Game and engine names belong to their owners, and this project is not connected to any of them.
