# Agent notes for TeleHawk

A BizHawk external tool that lets a phone's browser play the DS game running on
the PC. The name is spelled TeleHawk, as BizHawk and EmuHawk are, as the
operator decided. It won't be submitted to BizHawk.

## Scope

- **Nintendo DS only,** though the operator may widen it if there is demand.
- **The iPhone only for now,** as the operator decided: Safari, from the Home
  Screen, without Delta's iPad art. The browser tests also run Chrome and
  Firefox, since WebKit on Windows can't decode the video.
- **The controls are a Delta skin,** as the operator decided: Delta's standard
  DS skin by default, or a `.deltaskin` that the user loads in the browser.
  TeleHawk draws no layout of its own.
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
- **Rewind and fast-forward are BizHawk's own,** held from the tool's
  `GeneralUpdate` as keys on the PC would hold them, before BizHawk decides
  how to step: `PressRewind`, and an override of its `Fast Forward` hotkey,
  so that no setting changes. A client's choice lasts while it is connected.
  Sound is sent no faster than real time, and not at all while rewinding.
- **Sound is uncompressed** 16-bit stereo. Reading it takes nothing from
  BizHawk's speakers: `WaterboxCore.GetSamplesSync` doesn't consume samples.
- **The wire format** is documented in `Protocol.cs`. The client takes every
  value from the server's messages.
- **The emulator thread only copies.** Encoding and sending happen on the
  session's task, and a frame a client can't take in time is dropped before it
  is encoded.
- **Delta skins are the page's business.** `skin.ts` follows DeltaCore's
  parsing, layout and hit testing, since nothing on the web reads them.
  `skin-view.ts` puts the screens where the skin says and its art above them,
  whose screen areas are transparent. The layout used is the one whose shape
  is closest to the page's area, since a browser's tab gets only part of the
  screen. The folding iPhone's layouts are a last resort, and split view is
  never used. A loaded skin is used where it has a layout for the way up the
  page is, and Delta's otherwise.
- **In portrait, only the screens and buttons have to be on the page,** as the
  operator decided: the surrounding art may run past the top, behind the
  status bar, and past the bottom. Delta's skin has nothing above its top
  screen. Buttons stay 14 points above the bottom, where the home indicator is.
- **`src/web/delta-skin/` is Delta's standard skin,** its iPhone files byte for
  byte from `rileytestut/MelonDSDeltaCore` at
  `0a8a09a9416ba1c28abf00d4639f155915fb3c49` (Git LFS), under the AGPL as Delta
  is. `build.mjs` draws its PDFs to PNG with MuPDF and packs it, since pdf.js
  takes seconds to draw one at a phone's size.
- **Files are revalidated:** the server sends `no-cache` with an ETag, so a
  new DLL's page is used at once and an unchanged skin isn't sent again.
- **Full screen is the browser's own** where it has one for pages. iPhone's
  Safari has none, so there the page is added to the Home Screen.
- **Nothing zooms.** What takes touches sets `touch-action`: the page, the
  skin and the menu. iOS Safari ignores the viewport's `maximum-scale`.
- **Each newly pressed button ticks once,** as in Delta. An iPhone's Safari
  has no vibration, so `ios-vibrator-pro-max` is loaded there: it lays a native
  switch over what takes touches, and only the finger's own movement or lift of
  that switch ticks, so a tick waits for one of them. Because of it, the menu is
  moved out of the body, which it wraps; the content security policy allows
  inline styles, which it places its switches with; and the CSS names only what
  takes touches, since it covers every element with `touch-action: none`. Its
  background popup, which talks to api.vibrator.dev, stays off.
  `src/web/patches/` stops it starting an endless loop on every click.
- **Sharp pixels:** the server enlarges with nearest neighbor, and the screens'
  canvases are `image-rendering: pixelated`.
- **`fflate`, `idb-keyval`, `ios-vibrator-pro-max`, `mupdf` and `pdfjs-dist`
  are pinned exactly:** none is confirmed to follow SemVer. The page's script
  leaves out pdf.js, which it loads only for a skin with PDF art.

## Pitfalls

- `CancellationTokenSource.Cancel()` on a session aborts its socket on the
  calling thread, and after the listener has closed that never returns: it
  would freeze BizHawk as the tool's window closes. `StreamServer.Dispose` ends
  the client first.
- A `localhost` prefix makes `HttpListener` refuse the `Host` header that
  `tailscale serve` passes on. The IP-literal prefixes accept it.
- Safari ignores `drawImage`'s source rectangle for a `VideoFrame` (WebKit bug
  260459), which showed the top screen on both canvases. `video.ts` draws each
  whole frame onto a canvas and cuts the screens from that. A browser test
  imitates the bug, since no test browser on Windows has both WebKit and
  WebCodecs.
- `Joypad.SetAnalog` makes a sticky hold, which BizHawk XORs with the PC's own
  axis: where both are off center, the core gets the center. With the mouse
  bound to the touch screen, every touch landed there. `TeleHawkForm` sets the
  override adapter instead.
- An iPhone's Home Screen app with a translucent status bar gets a viewport one
  status bar short (WebKit bug 301108). iOS reads the status bar's style only
  when the app is added.
- Firefox ignores the color space given to `VideoDecoder`, so the stream
  itself says BT.709.
- Handed a canvas, pdf.js makes an opaque context of it, which covers the
  screens in black. `art.ts` hands it a context.
- Playwright's WebKit on Windows has neither Web Audio nor WebCodecs. The audio
  test is skipped there, and the picture test only checks that the page says
  so. Real Safari has both.
- Playwright's WebKit on Windows also has no `OffscreenCanvas`, loses the Cache
  API's contents on a reload, and, imitating an iPhone, removes
  `requestFullscreen` after `addInitScript`'s scripts have run.
- `Vortice.MediaFoundation`'s version in the test projects is the one BizHawk
  ships. It changes with BizHawk, not on its own.

## Testing in BizHawk

The form is only tested by running it. Use a copy of the BizHawk folder
without its `SaveRAM` and `State` folders, on a hidden desktop (the
`hidden-desktop` skill), with `--open-ext-tool-dll=TeleHawk`. In the copy's
`config.ini`, send sound to beamdump at volume 0, clear the RetroAchievements
login, and add the DLL to `TrustedExtTools`, or a dialog waits where nothing
can answer it.

A hidden desktop has no mouse, which hides what the mouse does to the stylus.
Test a touch off the screen's center, and read what the core receives with a
Lua script's `joypad.getwithmovie()`.

To test loading a skin, use the whole of Delta's standard one,
`Standard.deltaskin` in `rileytestut/MelonDSDeltaCore`. It is in Git LFS, so a
raw download gets only a pointer. The browser tests make their own.

## Layout

The root holds what its tools read from there: `global.json` and
`Directory.Build.props` (.NET), `.editorconfig`, `.pre-commit-config.yaml` and
`git-conventional-commits.yaml`, `.gitattributes`, `.gitignore`, `README.md`,
this file, and `LICENSE.md`, the AGPL byte for byte. Code is in `src/`: the
tool in `src/TeleHawk`, the web client and its browser tests in `src/web`
(pnpm's project). Delta's skin, in `src/web/delta-skin`, stays as published:
`.gitattributes` and the hooks leave it alone. Tests are in `tests/`,
with `tests/high-frame-rate.html`, which measures what an iPhone presents above
60 frames a second.
