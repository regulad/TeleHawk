// A tick for each button pressed. Only an iPhone can show that its own is felt.
import { expect } from '@playwright/test';
import { onSkin, play, test } from './fixtures';

test('ticks once for each button newly pressed, and never for the stylus', async ({ page, host }) => {
  // A vibration of the test's own, so that the polyfill isn't loaded and the calls can be counted.
  await page.addInitScript(() => {
    const counted = window as unknown as { ticks: number };
    counted.ticks = 0;
    navigator.vibrate = () => {
      counted.ticks++;
      return true;
    };
  });
  await play(page, host.url);
  const ticks = () => page.evaluate(() => (window as unknown as { ticks: number }).ticks);

  // A tap, without movement: the tick comes as the finger lifts.
  await page.mouse.move(...(await onSkin(page, 'b')));
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(ticks).toBe(1);

  // A press that stirs, then slides to another button: one tick each.
  const [x, y] = await onSkin(page, 'b');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y + 1);
  await expect.poll(ticks).toBe(2);
  await page.mouse.move(...(await onSkin(page, 'a')), { steps: 8 });
  await expect.poll(ticks).toBe(3);
  await page.mouse.up();

  await page.mouse.move(...(await onSkin(page, 'touch')));
  await page.mouse.down();
  await page.mouse.move(...(await onSkin(page, 'touch', 0.3, 0.3)), { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => host.lines.at(-1)).toBe('input 0 False 0 0');
  expect(await ticks()).toBe(3);
});

// WebKit as an iPhone has no vibration, as Safari doesn't. Every other test there plays through this.
test("lays the polyfill's switch over the skin where there is no vibration", async ({ page, host }) => {
  test.skip(test.info().project.name !== 'webkit-iphone', 'Only an iPhone is given the switches.');
  const problems = await play(page, host.url);
  const topmost = () =>
    page.evaluate(() => {
      const element = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      return element?.getAttribute('switch') === null ? element.id || element.tagName : 'switch';
    });

  await expect.poll(topmost).toBe('switch');
  // The menu is left out of its reach, and lies above it.
  await page.mouse.click(...(await onSkin(page, 'menu')));
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.locator('#overlay')).toBeHidden();

  // A press goes through the switch to the skin, and ticks.
  await page.evaluate(() => {
    const counted = window as unknown as { ticks: number };
    const vibrate = navigator.vibrate.bind(navigator);
    counted.ticks = 0;
    navigator.vibrate = (pattern) => {
      counted.ticks++;
      return vibrate(pattern as number);
    };
  });
  await page.mouse.move(...(await onSkin(page, 'a')));
  await page.mouse.down();
  await expect.poll(() => host.lines.at(-1)).toBe('input 16 False 0 0');
  await page.mouse.up();
  await expect.poll(() => host.lines.at(-1)).toBe('input 0 False 0 0');
  expect(await page.evaluate(() => (window as unknown as { ticks: number }).ticks)).toBe(1);
  expect(problems).toEqual([]);
});
