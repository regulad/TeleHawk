import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test as base, expect, type Page } from '@playwright/test';
const root = join(import.meta.dirname, '..', '..', '..');
const executable = join(root, 'tests', 'DevHost', 'bin', 'Release', 'net48', 'DevHost.exe');

// A server of its own for each test, since a newer client takes a server over from an older one.
export const test = base.extend<{ host: { url: string; lines: string[] } }>({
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

export async function play(page: Page, url: string): Promise<string[]> {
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
  await expect(page.locator('#skin canvas.art')).toBeVisible();
  return problems;
}

// Playwright's WebKit on Windows is built without Web Audio, which Safari has.
export function hasWebAudio(page: Page): Promise<boolean> {
  return page.evaluate(() => 'AudioContext' in window);
}

interface SkinItem {
  inputs: string[] | Record<string, string>;
  frame: { x: number; y: number; width: number; height: number };
}

interface Representation {
  mappingSize: { width: number; height: number };
  items: SkinItem[];
}

// Delta's standard DS skin, as the build packs it.
const stock = JSON.parse(readFileSync(join(root, 'src', 'web', 'delta-skin', 'info.json'), 'utf8')) as {
  representations: { iphone: Record<'standard' | 'edgeToEdge', Record<'portrait' | 'landscape', Representation>> };
};

/**
 * The page's point on one of the items of Delta's skin: the button of this name, "dpad" or "touch",
 * at this part of its frame.
 */
export async function onSkin(page: Page, input: string, across = 0.5, down = 0.5): Promise<[number, number]> {
  const art = (await page.locator('#skin canvas.art').boundingBox())!;
  // Which layout is shown, told by the shape of its art.
  const off = ({ mappingSize }: Representation) => Math.abs(mappingSize.width / mappingSize.height - art.width / art.height);
  const { standard, edgeToEdge } = stock.representations.iphone;
  const [shown] = [standard, edgeToEdge].flatMap((d) => [d.portrait, d.landscape]).sort((a, b) => off(a) - off(b));
  const { frame } = shown!.items.find(({ inputs }) =>
    Array.isArray(inputs) ? inputs.includes(input) : input === 'dpad' ? 'up' in inputs : input === 'touch' && 'x' in inputs,
  )!;
  const scale = art.width / shown!.mappingSize.width;
  return [art.x + (frame.x + frame.width * across) * scale, art.y + (frame.y + frame.height * down) * scale];
}

/** How far a point of one of the skin's screens is from a color, as the largest difference in any channel. */
export function difference(page: Page, screen: 'top' | 'bottom', expected: number[], down = 0.5): Promise<number> {
  return page.evaluate(
    ([index, wanted, part]) => {
      const element = document.querySelectorAll<HTMLCanvasElement>('#skin canvas.screen')[index]!;
      const data = element.getContext('2d')!.getImageData(element.width / 2, element.height * part, 1, 1).data;
      return Math.max(...wanted.map((value, channel) => Math.abs(data[channel]! - value)));
    },
    [screen === 'top' ? 0 : 1, expected, down] as const,
  );
}
