import { del, get, set } from 'idb-keyval';
import { AudioPlayer } from './audio';
import { Controls } from './controls';
import { decodable } from './negotiate';
import { encodeInput, type Hello, type Video } from './protocol';
import { parseSkin, type Skin } from './skin';
import { SkinView } from './skin-view';
import { Picture } from './video';

const RECONNECT_MILLISECONDS = 1000;
// A codec that fails this often isn't asked for again, until the page is reloaded.
const FAILURES_ALLOWED = 2;
// Delta's standard DS skin, which the build puts beside the page: the controls, unless the user loads
// another, whose file is kept in IndexedDB under this key.
const STOCK_SKIN = 'delta.deltaskin';
const SKIN_KEY = 'skin';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`The page has no #${id}.`);
  }

  return found as T;
}

const surface = element<HTMLDivElement>('skin');
const overlay = element<HTMLDivElement>('overlay');
const play = element<HTMLButtonElement>('play');
const status = element<HTMLParagraphElement>('status');
const notice = element<HTMLParagraphElement>('notice');
const skinFile = element<HTMLInputElement>('skin-file');
const removeSkin = element<HTMLButtonElement>('remove-skin');
const fullscreen = element<HTMLButtonElement>('fullscreen');
const hint = element<HTMLParagraphElement>('hint');
const speeds = element<HTMLFieldSetElement>('speed');
// Apart from the connection's status, which the next message from the server replaces.
const skinStatus = element<HTMLParagraphElement>('skin-status');

const audio = new AudioPlayer();
const view = new SkinView(surface, element('skin-menu'), () => {
  picture.targets = view.targets;
  controls.releaseAll();
});
const controls = new Controls(surface, view, sendInput, openMenu);
const failures = new Map<string, number>();
const failed = new Set<string>();
const picture = new Picture((video, error) => {
  console.error(`Can't decode ${video.codec}: ${error.message}`);
  const count = (failures.get(video.id) ?? 0) + 1;
  failures.set(video.id, count);
  if (error.name === 'NotSupportedError' || count >= FAILURES_ALLOWED) {
    failed.add(video.id);
  }

  // A new connection gets a new encoder, which starts with a keyframe, in a codec that works.
  socket?.close();
});

/** Answers the server's offer of codecs. */
async function negotiate(server: WebSocket, offered: Hello): Promise<void> {
  const codecs = await decodable(offered.offer, failed);
  notice.hidden = codecs.length > 0;
  notice.textContent = codecs.length ? '' : "This browser can't decode the picture here. It needs HTTPS and WebCodecs.";
  if (codecs.length && server.readyState === WebSocket.OPEN) {
    server.send(JSON.stringify({ codecs }));
  }
}

let socket: WebSocket | null = null;
let hello: Hello | null = null;
let started = false;
let soundFailed = false;
let lastInput = '';
let wakeLock: WakeLockSentinel | null = null;

function sendInput(): void {
  if (!hello || socket?.readyState !== WebSocket.OPEN) {
    return;
  }

  const message = encodeInput(hello, controls.pressed(), controls.stylus);
  const key = message.join();
  if (key !== lastInput) {
    lastInput = key;
    socket.send(message);
  }
}

/** An iPhone's browser has no full screen for pages, only for a page added to the Home Screen. */
function canFillScreen(): boolean {
  return typeof document.documentElement.requestFullscreen === 'function';
}

function fillScreen(): void {
  if (canFillScreen() && !document.fullscreenElement) {
    // Refused without a user's gesture; the game plays all the same.
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  }
}

/** What the overlay offers besides playing. */
function showChoices(): void {
  // Once playing: there is nothing to rewind or hurry before.
  speeds.hidden = !started;
  removeSkin.hidden = !custom;
  fullscreen.hidden = !canFillScreen() || document.fullscreenElement !== null;
  const installed = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
  hint.hidden = canFillScreen() || installed;
}

function showOverlay(action: string | null, message = ''): void {
  play.textContent = action ?? 'Connecting…';
  play.disabled = action === null;
  status.textContent = message;
  showChoices();
  overlay.hidden = false;
}

function openMenu(): void {
  controls.releaseAll();
  showOverlay(hello ? 'Resume' : null);
}

/** Asks for rewind, play or fast forward, which lasts until the next time, and shows it as chosen. */
function setSpeed(speed: string): void {
  speeds.querySelector<HTMLInputElement>(`input[value="${speed}"]`)!.checked = true;
  if (hello && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ speed }));
  }
}

let stock: Skin | null = null;
let custom: Skin | null = null;
let loading: Promise<void> | null = null;

/** The user's skin where it has a layout for the way up the page is, and Delta's otherwise. */
function showSkin(): void {
  view.show([custom, stock].filter((skin) => skin !== null));
  showChoices();
}

/** Fetches Delta's skin, again after a failure the next time this is called. */
function needStock(): void {
  if (!stock) {
    loading ??= fetch(STOCK_SKIN)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`the server answered ${response.status}`);
        }

        stock = parseSkin(new Uint8Array(await response.arrayBuffer()));
        showSkin();
      })
      .catch((error: unknown) => {
        loading = null;
        skinStatus.textContent = `Delta's skin didn't load: ${error instanceof Error ? error.message : String(error)}`;
      });
  }
}

async function loadFile(file: File): Promise<void> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const found = parseSkin(bytes);
    custom = found;
    showSkin();
    // Refused in some private windows; the skin then lasts until the page is closed.
    const kept = await set(SKIN_KEY, bytes).then(
      () => true,
      () => false,
    );
    const orientation = matchMedia('(orientation: portrait)').matches ? 'portrait' : 'landscape';
    const shown =
      view.skin === found
        ? `Using ${found.name}.`
        : `${found.name} has no ${orientation} layout, so Delta's skin shows this way up.`;
    skinStatus.textContent = kept ? shown : `${shown} This browser will forget it on reload.`;
  } catch (error) {
    skinStatus.textContent = error instanceof Error ? error.message : String(error);
  }
}
function onText(text: string): void {
  const message = JSON.parse(text) as Hello | Video;
  if (message.type === 'hello') {
    hello = message;
    lastInput = '';
    controls.touchSize = { width: message.touchWidth, height: message.touchHeight };
    needStock();
    // The server starts a new client at play.
    setSpeed('play');
    void negotiate(socket!, message);
    if (started) {
      overlay.hidden = true;
      sendInput();
    } else {
      showOverlay('Tap to play');
    }
  } else {
    picture.configure(message);
  }
}

function onBinary(data: ArrayBuffer): void {
  if (!hello) {
    return;
  }

  const [kind, flags = 0] = new Uint8Array(data, 0, hello.headerLength);
  const payload = data.slice(hello.headerLength);
  if (kind === hello.kinds.audio) {
    audio.push(payload);
  } else if (kind === hello.kinds.video) {
    picture.decode(payload, (flags & hello.keyFrameFlag) !== 0);
  }
}

function connect(): void {
  const url = new URL('.', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const next = new WebSocket(url);
  next.binaryType = 'arraybuffer';
  next.onmessage = (event: MessageEvent<string | ArrayBuffer>) =>
    typeof event.data === 'string' ? onText(event.data) : onBinary(event.data);
  next.onclose = (event) => {
    const replaced = event.code === hello?.replacedCloseCode;
    hello = null;
    picture.close();
    if (replaced) {
      // Reconnecting by itself would take the game back, and the two devices would trade it forever.
      started = false;
      showOverlay('Play here', 'Another device took over.');
    } else {
      showOverlay(null);
      setTimeout(connect, RECONNECT_MILLISECONDS);
    }
  };
  socket = next;
}

async function keepAwake(): Promise<void> {
  // Absent without HTTPS, and refused while the page is hidden.
  if (started && document.visibilityState === 'visible' && (!wakeLock || wakeLock.released)) {
    wakeLock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
  }
}

/** Closes the menu and plays, from a user's gesture, which sound and full screen need. */
function resume(sampleRate: number): void {
  overlay.hidden = true;
  void keepAwake();
  if (!soundFailed) {
    audio.start(sampleRate).catch((error: unknown) => {
      // The next press plays without it.
      soundFailed = true;
      showOverlay('Play without sound', error instanceof Error ? error.message : String(error));
    });
  }

  // On a phone or tablet. A window on a desktop is left as it is.
  if (matchMedia('(pointer: coarse)').matches) {
    fillScreen();
  }
}

play.addEventListener('click', () => {
  started = true;
  if (hello) {
    resume(hello.sampleRate);
  } else {
    showOverlay(null);
    connect();
  }
});

// Choosing a speed goes back to the game, where its effect shows.
speeds.addEventListener('change', (event) => {
  setSpeed((event.target as HTMLInputElement).value);
  if (hello) {
    resume(hello.sampleRate);
  }
});

skinFile.addEventListener('change', () => {
  const file = skinFile.files?.[0];
  // So that choosing the same file again is a change too.
  skinFile.value = '';
  if (file) {
    void loadFile(file);
  }
});

removeSkin.addEventListener('click', () => {
  custom = null;
  showSkin();
  skinStatus.textContent = '';
  void del(SKIN_KEY).catch(() => {});
});

fullscreen.addEventListener('click', () => {
  fillScreen();
  fullscreen.hidden = true;
});

for (const button of document.querySelectorAll('[data-menu]')) {
  button.addEventListener('click', openMenu);
}

// iOS Safari zooms on a double tap and on a pinch, whatever the viewport says, unless the touch's
// default is prevented. The menu button keeps its own, which is its click.
surface.addEventListener(
  'touchend',
  (event) => {
    if (!(event.target as Element).closest('button[data-menu]')) {
      event.preventDefault();
    }
  },
  { passive: false },
);
document.addEventListener('gesturestart', (event) => event.preventDefault());

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    controls.releaseAll();
    // Nothing should run on unwatched.
    setSpeed('play');
  } else {
    void keepAwake();
  }
});

// Gamepads have no events for presses, so they are read once per frame.
function poll(): void {
  sendInput();
  requestAnimationFrame(poll);
}

// The polyfill for haptics wraps everything in the body and lays switches over what is touched. The
// menu goes outside, where it is left as it is.
document.documentElement.append(overlay);
// Safari has no vibration API. This gives an iPhone one, by way of the switch control's own tap.
if (!('vibrate' in navigator)) {
  void import('ios-vibrator-pro-max').catch(() => {});
}

needStock();
connect();
poll();
// A skin that no longer parses, or a browser that keeps nothing, leaves Delta's.
void get<Uint8Array>(SKIN_KEY)
  .then((bytes) => {
    if (bytes) {
      custom = parseSkin(bytes);
      showSkin();
    }
  })
  .catch(() => {});
