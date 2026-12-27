// What a phone's browser does around the game: zoom, full screen and scaling.
import { expect } from '@playwright/test';
import { play, test } from './fixtures';

test('lets no double tap zoom the page', async ({ page, host }) => {
  await play(page, host.url);

  // Across the page: what a touch lands on, or an ancestor of it, forbids the double tap.
  const zoomable = await page.evaluate(() => {
    const points = [];
    for (let x = 5; x < innerWidth; x += 40) {
      for (let y = 5; y < innerHeight; y += 40) {
        let element = document.elementFromPoint(x, y);
        while (element && !['none', 'manipulation'].includes(getComputedStyle(element).touchAction)) {
          element = element.parentElement;
        }

        if (!element) {
          points.push(`${x},${y}`);
        }
      }
    }

    return points;
  });
  expect(zoomable).toEqual([]);

  // iOS Safari is stopped by preventing the touch's default, but not on the menu's button, a click.
  const prevented = await page.evaluate(() =>
    ['#skin canvas.screen', '#skin canvas.art', '#skin', 'button[data-menu]'].map((selector) => {
      const event = new Event('touchend', { bubbles: true, cancelable: true });
      document.querySelector(selector)!.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );
  expect(prevented).toEqual([true, true, true, false]);
});

test('goes full screen on a touch device when play starts', async ({ page, host }) => {
  await page.goto(host.url);
  await expect(page.getByRole('button', { name: 'Tap to play' })).toBeVisible();
  // Added once the page is loaded: WebKit as an iPhone takes the property away after init scripts.
  await page.evaluate(() => {
    document.documentElement.requestFullscreen = () => {
      const counted = window as unknown as { asked?: number };
      counted.asked = (counted.asked ?? 0) + 1;
      return Promise.resolve();
    };
  });
  await page.getByRole('button', { name: 'Tap to play' }).click();

  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  if (test.info().project.name === 'webkit-iphone') {
    expect(coarse).toBe(true);
  }

  expect(await page.evaluate(() => (window as unknown as { asked?: number }).asked ?? 0)).toBe(coarse ? 1 : 0);
});

test('says how to fill the screen where a page has no full screen', async ({ page, host }) => {
  await page.addInitScript(() => {
    delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen;
  });
  await page.goto(host.url);

  await expect(page.getByText('add this page to your Home Screen')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Full screen' })).toBeHidden();
});

test('enlarges the screens into sharp pixels', async ({ page, host }) => {
  // No server, so that nothing else draws on the screens.
  await page.routeWebSocket(/./, () => {});
  await page.goto(host.url);
  await expect(page.locator('#skin canvas.art')).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('overlay')!.hidden = true;
    const canvas = document.querySelector<HTMLCanvasElement>('#skin canvas.screen')!;
    canvas.width = canvas.height = 2;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#000';
    context.fillRect(0, 0, 2, 2);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 1, 1);
    context.fillRect(1, 1, 1, 1);
  });

  // The shades along a line across the enlarged 2x2 checkerboard: smoothing would blend them.
  const blended = async () => {
    const image = (await page.locator('#skin canvas.screen').first().screenshot({ caret: 'initial' })).toString('base64');
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const row = context.getImageData(0, Math.floor(bitmap.height / 4), bitmap.width, 1).data;
      let count = 0;
      // Not the edges, where the skin's frame around the screen may reach in.
      for (let x = Math.ceil(bitmap.width / 20); x < bitmap.width * 0.95; x++) {
        const shade = row[x * 4]!;
        count += shade > 30 && shade < 225 ? 1 : 0;
      }

      return count;
    }, image);
  };
  expect(await blended()).toBe(0);

  // The measurement does see smoothing where there is some.
  await page.evaluate(() => (document.querySelector<HTMLCanvasElement>('#skin canvas.screen')!.style.imageRendering = 'auto'));
  expect(await blended()).toBeGreaterThan(0);
});
