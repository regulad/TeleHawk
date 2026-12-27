// Rewind, play and fast forward, chosen in the menu.
import { expect } from '@playwright/test';
import { onSkin, play, test } from './fixtures';

test('rewinds, plays and fast-forwards from the menu, and plays again once hidden', async ({ page, host }) => {
  const problems = await play(page, host.url);
  const speed = () => host.lines.filter((line) => line.startsWith('speed')).at(-1);
  const choose = async (name: string) => {
    await page.mouse.click(...(await onSkin(page, 'menu')));
    await page.getByText(name, { exact: true }).click();
    // Choosing goes back to the game.
    await expect(page.locator('#overlay')).toBeHidden();
  };

  await page.mouse.click(...(await onSkin(page, 'menu')));
  await expect(page.getByRole('radio', { name: 'Play', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Resume' }).click();

  await choose('Fast forward');
  await expect.poll(speed).toBe('speed FastForward');
  await choose('Rewind');
  await expect.poll(speed).toBe('speed Rewind');
  await page.mouse.click(...(await onSkin(page, 'menu')));
  await expect(page.getByRole('radio', { name: 'Rewind' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Fast forward' })).not.toBeChecked();
  await page.getByText('Play', { exact: true }).click();
  await expect.poll(speed).toBe('speed Play');

  await choose('Fast forward');
  await expect.poll(speed).toBe('speed FastForward');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(speed).toBe('speed Play');
  expect(problems).toEqual([]);
});
