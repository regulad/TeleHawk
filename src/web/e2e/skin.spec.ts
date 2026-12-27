// Loads a Delta skin made here, and plays through it.
import { expect, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { onSkin, play, test } from './fixtures';

// The skin's own coordinates. In a 393x852 window it is scaled to fit, and centered.
const MAPPING = { width: 400, height: 800 };
const TOP = { x: 20, y: 20, width: 360, height: 270 };
const BOTTOM = { x: 20, y: 300, width: 360, height: 270 };
const A = { x: 300, y: 650, width: 60, height: 60 };

/** A one-page PDF that paints one green square and leaves the rest of the page transparent. */
function pdf({ width, height }: typeof MAPPING, square: typeof A): Uint8Array {
  const paint = `0 0.8 0 rg ${square.x} ${height - square.y - square.height} ${square.width} ${square.height} re f`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return strToU8(body);
}

function skin(gameTypeIdentifier = 'com.rileytestut.delta.game.ds'): Buffer {
  const info = {
    name: 'Test skin',
    gameTypeIdentifier,
    representations: {
      iphone: {
        edgeToEdge: {
          portrait: {
            assets: { resizable: 'art.pdf' },
            mappingSize: MAPPING,
            extendedEdges: { top: 5, bottom: 5, left: 5, right: 5 },
            screens: [
              { inputFrame: { x: 0, y: 0, width: 256, height: 192 }, outputFrame: TOP },
              { inputFrame: { x: 0, y: 192, width: 256, height: 192 }, outputFrame: BOTTOM },
            ],
            items: [
              { inputs: { up: 'up', down: 'down', left: 'left', right: 'right' }, frame: { x: 20, y: 620, width: 150, height: 150 } },
              { inputs: ['a'], frame: A },
              { inputs: ['menu'], frame: { x: 185, y: 760, width: 40, height: 30 } },
              { inputs: { x: 'touchScreenX', y: 'touchScreenY' }, frame: BOTTOM, extendedEdges: { top: 0, bottom: 0, left: 0, right: 0 } },
            ],
          },
        },
      },
    },
  };
  return Buffer.from(zipSync({ 'info.json': strToU8(JSON.stringify(info)), 'art.pdf': pdf(MAPPING, A) }));
}

test.use({ viewport: { width: 393, height: 852 } });

async function load(page: Page, buffer = skin()): Promise<void> {
  await page.locator('#skin-file').setInputFiles({ name: 'Test.deltaskin', mimeType: 'application/zip', buffer });
}

/** Loads the skin and waits until it is shown and kept. */
async function use(page: Page): Promise<void> {
  await load(page);
  await expect(page.getByText('Using Test skin.')).toBeVisible();
}

/** The page's point for a point of the skin. */
async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const art = (await page.locator('#skin canvas.art').boundingBox())!;
  const scale = art.width / MAPPING.width;
  return [art.x + x * scale, art.y + y * scale];
}

/** How far what the window shows at a point is from a color. */
async function shown(page: Page, [x, y]: [number, number], expected: number[]): Promise<number> {
  const image = (await page.screenshot({ scale: 'css', caret: 'initial' })).toString('base64');
  return page.evaluate(
    async ([data, px, py, wanted]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const pixel = context.getImageData(px, py, 1, 1).data;
      return Math.max(...wanted.map((value, channel) => Math.abs(pixel[channel]! - value)));
    },
    [image, x, y, expected] as const,
  );
}

test('shows a Delta skin: the screens where it puts them, under its art', async ({ page, host }) => {
  const problems = await play(page, host.url);
  await page.mouse.click(...(await onSkin(page, 'menu')));
  await use(page);
  await page.getByRole('button', { name: 'Resume' }).click();

  await expect(page.locator('#skin canvas.art')).toBeVisible();
  await expect(page.locator('#skin')).toHaveAttribute('data-skin', 'Test skin');
  await expect.poll(async () => shown(page, await at(page, 330, 680), [0, 204, 0])).toBeLessThan(10);
  if (await page.evaluate(() => 'VideoDecoder' in window)) {
    await expect.poll(async () => shown(page, await at(page, 200, 155), [0xc0, 0x20, 0x20])).toBeLessThan(12);
    await expect.poll(async () => shown(page, await at(page, 200, 435), [0x20, 0x30, 0xc0])).toBeLessThan(12);
  }

  expect(problems).toEqual([]);
});

test("presses the skin's buttons, its d-pad and its touch screen", async ({ page, host }) => {
  await page.goto(host.url);
  await use(page);
  await play(page, host.url);
  await expect(page.locator('#skin canvas.art')).toBeVisible();
  const input = () => host.lines.at(-1);
  const press = async (x: number, y: number) => {
    await page.mouse.move(...(await at(page, x, y)));
    await page.mouse.down();
  };

  // A, on the button itself and in the margin its extended edge adds.
  for (const x of [330, 297]) {
    await press(x, 680);
    await expect.poll(input).toBe('input 16 False 0 0');
    await page.mouse.up();
    await expect.poll(input).toBe('input 0 False 0 0');
  }

  // The pad's right third, then its upper left corner.
  await press(160, 695);
  await expect.poll(input).toBe('input 8 False 0 0');
  await page.mouse.move(...(await at(page, 35, 635)));
  await expect.poll(input).toBe('input 5 False 0 0');
  await page.mouse.up();

  // A quarter across the touch screen and three quarters down it.
  await press(BOTTOM.x + BOTTOM.width * 0.25, BOTTOM.y + BOTTOM.height * 0.75);
  await expect
    .poll(() => {
      const [, mask, touching, x, y] = (input() ?? '').split(' ');
      return mask === '0' && touching === 'True' && Math.abs(Number(x) - 64) <= 1 && Math.abs(Number(y) - 144) <= 1;
    })
    .toBe(true);
  await page.mouse.up();
  await expect.poll(input).toBe('input 0 False 0 0');
});

test('keeps the skin, opens the menu from it, and goes back to Delta\'s there', async ({ page, host }) => {
  await page.goto(host.url);
  await use(page);
  await play(page, host.url);
  await page.reload();
  await play(page, host.url);

  const shown = page.locator('#skin');
  await expect(shown).toHaveAttribute('data-skin', 'Test skin');
  await page.mouse.click(...(await at(page, 205, 775)));
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.getByRole('button', { name: "Use Delta's skin" }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(shown).toHaveAttribute('data-skin', 'Standard DS');

  await page.reload();
  await play(page, host.url);
  await expect(shown).toHaveAttribute('data-skin', 'Standard DS');
});

test("shows Delta's skin the way up a skin has no layout for", async ({ page, host }) => {
  await page.goto(host.url);
  await use(page);
  await play(page, host.url);
  const shown = page.locator('#skin');
  await expect(shown).toHaveAttribute('data-skin', 'Test skin');

  await page.setViewportSize({ width: 852, height: 393 });
  await expect(shown).toHaveAttribute('data-skin', 'Standard DS');

  await page.setViewportSize({ width: 393, height: 852 });
  await expect(shown).toHaveAttribute('data-skin', 'Test skin');
});
test("says why a skin can't be used", async ({ page, host }) => {
  await page.goto(host.url);

  await load(page, skin('com.rileytestut.delta.game.gba'));
  await expect(page.getByText("This skin isn't for the Nintendo DS.")).toBeVisible();

  await load(page, Buffer.from('not a zip'));
  await expect(page.getByText("This isn't a Delta skin: it isn't a zip file.")).toBeVisible();
});

// An iPhone 16 Pro's Home Screen app gets its 402x874 screen less the status bar.
test("fills the width under a status bar, with Delta's art running off the page", async ({ page, host }) => {
  await page.setViewportSize({ width: 402, height: 812 });
  await play(page, host.url);

  const art = (await page.locator('#skin canvas.art').boundingBox())!;
  expect([art.x, art.width].map(Math.round)).toEqual([0, 402]);
  // What is above the top screen is off the page, which starts with that screen.
  expect(art.y).toBeLessThan(0);
  expect((await page.locator('#skin canvas.screen').first().boundingBox())!.y).toBeCloseTo(0, 0);
  const [, startBottom] = await onSkin(page, 'start', 0.5, 1);
  expect(812 - startBottom).toBeGreaterThanOrEqual(14);
});
