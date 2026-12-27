# TeleHawk

Play a BizHawk Nintendo DS game from your phone's browser.

TeleHawk is an external tool for [BizHawk](https://github.com/TASEmulators/BizHawk).
It streams both DS screens and the game's sound to a web page, and sends your
touches and buttons back. BizHawk on your PC stays the only copy of the game,
so your save, Lua scripts such as Archipelago's connector, and trackers keep
working as before. It is not affiliated with the BizHawk team.

TeleHawk targets only the Nintendo DS and the iPhone for now. It may expand to
other systems and devices if there is demand.

## Requirements

- BizHawk 2.11.1 on Windows.
- [Tailscale](https://tailscale.com/) on the PC and the phone, with HTTPS
  certificates enabled for the tailnet.
- An iPhone with a current Safari.

## Use

1. Copy `TeleHawk.dll` into BizHawk's `ExternalTools` folder.
2. Open a DS game, then **Tools > External Tool > TeleHawk**. BizHawk asks once
   whether to trust it.
3. Run the `tailscale serve` command that the TeleHawk window shows. Windows may
   want an administrator's terminal for it.
4. On the iPhone, open the address that `tailscale serve status` prints, add it
   to the Home Screen, and play from there: that is the only way it gets the
   whole screen.

The controls are [Delta](https://github.com/rileytestut/Delta)'s standard
Nintendo DS skin, and each button you press ticks, as in Delta. To use another,
open the menu with the skin's menu button, tap **Load a Delta skin** and pick a
DS `.deltaskin` file. The browser keeps it; a page on the Home Screen keeps its
own, so load it there. The same menu goes back to Delta's.

The same menu rewinds and fast-forwards the game, with BizHawk's own rewind,
which has to be enabled, and fast-forward speed.

The video is AV1 where the PC's graphics card encodes it and the phone decodes
it, and H.264 otherwise; the two agree on it when the page connects.

The server runs while the TeleHawk window is open. Sound has to stay enabled
in BizHawk; turn its volume down if the PC should stay quiet. Every screen
layout works except a rotated one.

Anyone on your tailnet who opens the address can watch and play. A newer
device takes over from an older one.

## Build

This takes the .NET 10 SDK, pnpm, and a BizHawk 2.11.1 folder.

```powershell
$env:BIZHAWK_HOME = 'C:\path\to\BizHawk-2.11.1-win-x64'
dotnet build src/TeleHawk -c Release
```

The DLL lands in `src/TeleHawk/bin/Release/net48`.

To test, which needs no BizHawk:

```powershell
dotnet run --project tests/TeleHawk.Tests
dotnet build tests/DevHost -c Release
cd src/web
pnpm install
pnpm exec playwright install chromium firefox webkit
pnpm run build
pnpm test
```

## LLM usage

<!--AI_USAGE_DISCLOSED-->
Anthropic's Claude Code using the model Claude Sonnet 5.6 was used to
accelerate the iteration of this project.

## License

TeleHawk is free software under the GNU Affero General Public License,
version 3 or (at your option) any later version. See [LICENSE.md](LICENSE.md).
The default skin is Delta's, by Riley Testut, under the AGPL, version 3.
