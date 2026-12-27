import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

const root = join(import.meta.dirname, '..', '..', '..');
const executable = join(root, 'tests', 'DevHost', 'bin', 'Release', 'net48', 'DevHost.exe');

// A server of its own for each test, since a newer client takes a server over from an older one.
const test = base.extend<{ host: { url: string; lines: string[] } }>({
  host: async ({}, use) => {
    const port = 30000 + Math.floor(Math.random() * 2000);
    const child = spawn(executable, [String(port), join(root, 'src', 'web', 'dist')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Listened for from the start: an event that has already fired is never delivered again.
    const exited = once(child, 'exit') as Promise<[number | null]>;
    let errors = '';
    child.stderr.on('data', (chunk) => (errors += chunk));
    const lines: string[] = [];
    await new Promise<void>((resolve, reject) => {
      createInterface(child.stdout).on('line', (line) => {
        lines.push(line);
        resolve();
      });
      void exited.then(([code]) => reject(new Error(`DevHost exited with ${code}: ${errors}`)));
    });

    await use({ url: `http://127.0.0.1:${port}/`, lines });

    const early = child.exitCode;
    child.stdin.end();
    const late = new Promise<['running']>((resolve) => setTimeout(resolve, 10_000, ['running']).unref());
    const [code] = await Promise.race([exited, late]);
    if (code === 'running') {
      child.kill();
    }

    expect({ diedDuringTheTest: early, atTeardown: code, errors }).toEqual({
      diedDuringTheTest: null,
      atTeardown: 0,
      errors: '',
    });
  },
});

async function play(page: Page, url: string): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(message.text());
    }
  });
  await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (args[0] instanceof ArrayBuffer) {
        const window_ = window as unknown as { sound?: number };
        window_.sound = (window_.sound ?? 0) + args[0].byteLength;
      }

      return Reflect.apply(send, this, args);
    } as typeof send;
  });
  await page.goto(url);
  await page.getByRole('button', { name: 'Tap to play' }).click();
  if (!(await hasWebAudio(page))) {
    await page.getByRole('button', { name: 'Play without sound' }).click();
  }

  await expect(page.locator('#overlay')).toBeHidden();
  return problems;
}

// Playwright's WebKit on Windows is built without Web Audio, which Safari has.
function hasWebAudio(page: Page): Promise<boolean> {
  return page.evaluate(() => 'AudioContext' in window);
}

async function center(target: Locator, across = 0.5, down = 0.5): Promise<[number, number]> {
  const box = (await target.boundingBox())!;
  return [box.x + box.width * across, box.y + box.height * down];
}

/** How far a point of a canvas is from a color, as the largest difference in any channel. */
function difference(page: Page, id: string, expected: number[], down = 0.5): Promise<number> {
  return page.evaluate(
    ([canvas, wanted, part]) => {
      const element = document.getElementById(canvas) as HTMLCanvasElement;
      const data = element.getContext('2d')!.getImageData(element.width / 2, element.height * part, 1, 1).data;
      return Math.max(...wanted.map((value, channel) => Math.abs(data[channel]! - value)));
    },
    [id, expected, down] as const,
  );
}

// Safari's engine ignores the source rectangle when a VideoFrame is drawn
// (https://bugs.webkit.org/show_bug.cgi?id=260459). Playwright's WebKit on Windows can't decode video,
// so this imitates the bug in the engines that can.
test('keeps the screens apart where the source rectangle is ignored', async ({ page, host }) => {
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage as (...args: unknown[]) => void;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const ignored = args.length === 9 && 'VideoFrame' in window && args[0] instanceof VideoFrame;
      draw.apply(this, ignored ? [args[0], ...args.slice(5)] : args);
    } as typeof CanvasRenderingContext2D.prototype.drawImage;
  });
  await play(page, host.url);
  test.skip(!(await page.evaluate(() => 'VideoDecoder' in window)), "Playwright's WebKit on Windows has no WebCodecs.");

  // Each canvas holds one screen from its top to its bottom, and nothing of the other.
  for (const down of [0.25, 0.75]) {
    await expect.poll(() => difference(page, 'top', [0xc0, 0x20, 0x20], down)).toBeLessThan(10);
    await expect.poll(() => difference(page, 'bottom', [0x20, 0x30, 0xc0], down)).toBeLessThan(10);
  }
});

test('draws each screen on its own canvas', async ({ page, host }) => {
  const problems = await play(page, host.url);

  // Playwright's WebKit on Windows has no WebCodecs either; the page says why there is no picture.
  if (!(await page.evaluate(() => 'VideoDecoder' in window))) {
    await expect(page.locator('#notice')).toContainText("can't decode");
    return;
  }

  // H.264 is lossy, so a flat color comes back a few levels off.
  await expect.poll(() => difference(page, 'top', [0xc0, 0x20, 0x20])).toBeLessThan(10);
  await expect.poll(() => difference(page, 'bottom', [0x20, 0x30, 0xc0])).toBeLessThan(10);
  await expect(page.locator('#top')).toHaveJSProperty('width', 512);
  await expect(page.locator('#notice')).toBeHidden();
  expect(problems).toEqual([]);
});

/** The video messages the page receives, which name the codec in use. */
function videoMessages(page: Page): { id: string }[] {
  const messages: { id: string }[] = [];
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('{"type":"video"')) {
        messages.push(JSON.parse(payload) as { id: string });
      }
    }),
  );
  return messages;
}

// The server offers AV1 first where the PC's GPU encodes it, which GitHub's runners can't.
for (const [refused, expected] of [
  ['', 'av1'],
  ['av01', 'h264'],
] as const) {
  test(`agrees on ${expected}${refused ? ' when the browser refuses AV1' : ' where it can'}`, async ({ page, host }) => {
    await page.addInitScript((prefix) => {
      if (prefix && 'VideoDecoder' in window) {
        const ask = VideoDecoder.isConfigSupported.bind(VideoDecoder);
        VideoDecoder.isConfigSupported = async (config) =>
          config.codec.startsWith(prefix) ? { supported: false, config } : ask(config);
      }
    }, refused);
    let offered: string[] = [];
    page.on('websocket', (socket) =>
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string' && payload.startsWith('{"type":"hello"')) {
          offered = (JSON.parse(payload) as { offer: { id: string }[] }).offer.map(({ id }) => id);
        }
      }),
    );
    const videos = videoMessages(page);
    const problems = await play(page, host.url);
    test.skip(!(await page.evaluate(() => 'VideoDecoder' in window)), "Playwright's WebKit on Windows has no WebCodecs.");
    test.skip(!offered.includes('av1'), 'This PC has no AV1 encoder.');

    await expect.poll(() => videos.at(-1)?.id).toBe(expected);
    await expect.poll(() => difference(page, 'top', [0xc0, 0x20, 0x20])).toBeLessThan(10);
    await expect.poll(() => difference(page, 'bottom', [0x20, 0x30, 0xc0])).toBeLessThan(10);
    expect(problems).toEqual([]);
  });
}

test('hands the sound to the audio worklet', async ({ page, host }) => {
  const problems = await play(page, host.url);
  test.skip(!(await hasWebAudio(page)), "Playwright's WebKit on Windows has no Web Audio.");

  // Half a second of 16-bit stereo at 44.1 kHz.
  await expect.poll(() => page.evaluate(() => (window as unknown as { sound?: number }).sound ?? 0)).toBeGreaterThan(88200);
  expect(problems).toEqual([]);
});

test('holds buttons while they are held, and follows a finger between them', async ({ page, host }) => {
  await play(page, host.url);

  await page.mouse.move(...(await center(page.locator('button[data-button="B"]'))));
  await page.mouse.down();
  await expect.poll(() => host.lines.at(-1)).toBe('input 32 False 0 0');

  await page.mouse.move(...(await center(page.locator('button[data-button="A"]'))));
  await expect.poll(() => host.lines.at(-1)).toBe('input 16 False 0 0');

  await page.mouse.up();
  await expect.poll(() => host.lines.at(-1)).toBe('input 0 False 0 0');
});

test('reads the directional pad, diagonals included', async ({ page, host }) => {
  await play(page, host.url);
  const pad = page.locator('#dpad');

  await page.mouse.move(...(await center(pad, 0.95, 0.5)));
  await page.mouse.down();
  await expect.poll(() => host.lines.at(-1)).toBe('input 8 False 0 0');

  await page.mouse.move(...(await center(pad, 0.15, 0.15)));
  // Up and Left.
  await expect.poll(() => host.lines.at(-1)).toBe('input 5 False 0 0');
  await page.mouse.up();
});

test('puts the stylus where the touch screen is touched', async ({ page, host }) => {
  await play(page, host.url);

  await page.mouse.move(...(await center(page.locator('#bottom'), 0.25, 0.75)));
  await page.mouse.down();
  await expect
    .poll(() => {
      const [, mask, touching, x, y] = (host.lines.at(-1) ?? '').split(' ');
      return mask === '0' && touching === 'True' && Math.abs(Number(x) - 64) <= 1 && Math.abs(Number(y) - 144) <= 1;
    })
    .toBe(true);

  await page.mouse.up();
  await expect.poll(() => host.lines.at(-1)).toBe('input 0 False 0 0');
});

test('gives the game to a newer device', async ({ page, host, context }) => {
  await play(page, host.url);

  await play(await context.newPage(), host.url);

  await expect(page.getByText('Another device took over.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play here' })).toBeEnabled();
});
