# Agent notes for TeleHawk

A BizHawk external tool that lets a phone's browser play the DS game running on
the PC. The name is spelled TeleHawk, as BizHawk and EmuHawk are, as the
operator decided. It won't be submitted to BizHawk.

## Scope

- **Nintendo DS only,** though the operator may widen it if there is demand.
- **iPhone Safari first;** current Safari, Chrome, and Firefox are in scope.
- **A plain touch layout,** as the operator decided. No controller skins.
- **Not:** a 3DS client, or an emulator of its own. BizHawk stays the only
  copy of the game.

## Design

- **One DLL.** BizHawk loads every DLL at the top of `ExternalTools` as a tool,
  so the server, the glue and the built web client all go into
  `TeleHawk.dll`. It compiles against BizHawk 2.11.1's own assemblies and
  ships none of them.
- **`src/TeleHawk/Server/` knows nothing of BizHawk.** `TeleHawkForm.cs` is the
  only glue. The tests and `tests/DevHost` compile the server's sources
  directly.
- **Loopback only.** `HttpListener` listens on `[::1]` and `127.0.0.1`, and
  `tailscale serve` gives the phone HTTPS, which audio worklets, gamepads, the
  wake lock and WebCodecs all need. `AccessRules.cs` checks `Host` and
  `Origin`, against web pages open on the PC.
- **Screens come from the settings, not the picture,** as the operator
  decided. `DsScreens.cs` repeats BizHawk's arithmetic for where the DS core
  puts each screen. `ComposedPicture.cs` cuts both out and stacks them at
  least twice their size, so that the client sees one arrangement.
- **Codecs are negotiated,** as an offer and an answer over the WebSocket.
  The server offers what the PC can encode, the best first: AV1 where the GPU
  has an encoder, then H.264. The page answers with what it can decode
  (`VideoDecoder.isConfigSupported`), hardware first
  (`mediaCapabilities.decodingInfo`), and drops a codec that keeps failing.
  H.264 is the floor: its encoder is Windows' own software one, on every PC.
  WebRTC's negotiation isn't used, since the server isn't a WebRTC endpoint.
- **Encoders are Media Foundation transforms,** through the Vortice binding
  BizHawk ships, in limited-range BT.709 (`VideoEncoder.cs`). Hardware ones
  are asynchronous and driven by their events. One encoded picture holds both
  screens, so they can't drift apart, and each client has its own encoder,
  which starts with a keyframe.
- **Sound is uncompressed** 16-bit stereo. Reading it takes nothing from
  BizHawk's speakers: `WaterboxCore.GetSamplesSync` doesn't consume samples.
- **The wire format** is documented in `Protocol.cs`. The client takes every
  value from the server's messages.
- **The emulator thread only copies.** Encoding and sending happen on the
  session's task, and a frame a client can't take in time is dropped before it
  is encoded.

## Pitfalls

- `CancellationTokenSource.Cancel()` on a session aborts its socket on the
  calling thread, and after the listener has closed that never returns: it
  would freeze BizHawk as the tool's window closes. `StreamServer.Dispose` ends
  the client first.
- A `localhost` prefix makes `HttpListener` refuse the `Host` header that
  `tailscale serve` passes on. The IP-literal prefixes accept it.
- Safari ignores `drawImage`'s source rectangle for a `VideoFrame` (WebKit bug
  260459), which showed the top screen on both canvases. `video.ts` draws the
  whole picture shifted instead. A browser test imitates the bug, since no
  test browser on Windows has both WebKit and WebCodecs.
- Firefox ignores the color space given to `VideoDecoder`, so the stream
  itself says BT.709.
- Playwright's WebKit on Windows has neither Web Audio nor WebCodecs. The audio
  test is skipped there, and the picture test only checks that the page says
  so. Real Safari has both.
- `Vortice.MediaFoundation`'s version in the test projects is the one BizHawk
  ships. It changes with BizHawk, not on its own.

## Testing in BizHawk

The form is only tested by running it. Use a copy of the BizHawk folder
without its `SaveRAM` and `State` folders, on a hidden desktop (the
`hidden-desktop` skill), with `--open-ext-tool-dll=TeleHawk`. In the copy's
`config.ini`, send sound to beamdump at volume 0, clear the RetroAchievements
login, and add the DLL to `TrustedExtTools`, or a dialog waits where nothing
can answer it.

## Layout

The root holds what its tools read from there: `global.json` and
`Directory.Build.props` (.NET), `.editorconfig`, `.pre-commit-config.yaml` and
`git-conventional-commits.yaml`, `.gitattributes`, `.gitignore`, `README.md`,
this file, and `LICENSE.md`, the AGPL byte for byte. Code is in `src/`: the
tool in `src/TeleHawk`, the web client and its browser tests in `src/web`
(pnpm's project). Tests are in `tests/`.
