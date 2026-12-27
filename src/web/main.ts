import { AudioPlayer } from './audio';
import { Controls } from './controls';
import { decodable } from './negotiate';
import { encodeInput, type Hello, type Video } from './protocol';
import { Picture } from './video';

const RECONNECT_MILLISECONDS = 1000;
// A codec that fails this often isn't asked for again, until the page is reloaded.
const FAILURES_ALLOWED = 2;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`The page has no #${id}.`);
  }

  return found as T;
}

const screens = { top: element<HTMLCanvasElement>('top'), bottom: element<HTMLCanvasElement>('bottom') };
const overlay = element<HTMLDivElement>('overlay');
const play = element<HTMLButtonElement>('play');
const status = element<HTMLParagraphElement>('status');
const notice = element<HTMLParagraphElement>('notice');

const audio = new AudioPlayer();
const controls = new Controls(document.querySelector('main')!, screens.bottom, sendInput);
const failures = new Map<string, number>();
const failed = new Set<string>();
const picture = new Picture(screens.top, screens.bottom, (video, error) => {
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

function showOverlay(action: string | null, message = ''): void {
  play.textContent = action ?? 'Connecting…';
  play.disabled = action === null;
  status.textContent = message;
  overlay.hidden = false;
}

function onText(text: string): void {
  const message = JSON.parse(text) as Hello | Video;
  if (message.type === 'hello') {
    hello = message;
    lastInput = '';
    controls.touchSize = { width: message.touchWidth, height: message.touchHeight };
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

play.addEventListener('click', () => {
  started = true;
  if (!hello) {
    showOverlay(null);
    connect();
    return;
  }

  overlay.hidden = true;
  void keepAwake();
  if (!soundFailed) {
    audio.start(hello.sampleRate).catch((error: unknown) => {
      // The next press plays without it.
      soundFailed = true;
      showOverlay('Play without sound', error instanceof Error ? error.message : String(error));
    });
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    controls.releaseAll();
  } else {
    void keepAwake();
  }
});

// Gamepads have no events for presses, so they are read once per frame.
function poll(): void {
  sendInput();
  requestAnimationFrame(poll);
}

connect();
poll();
