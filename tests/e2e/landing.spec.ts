/// <reference lib="dom" />
/** The home page: the 3D scene draws and opens, and music plays only when asked. */
import { devices, expect, test } from '@playwright/test';

// Test machines have no graphics card, so WebGL runs in software.
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } });

test('a cena 3D abre pelo teclado e a música só toca quando pedem', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.setViewportSize(devices['Desktop Chrome'].viewport);
  await page.goto('/');
  await expect(page.locator('.hero-scene[data-scene="ready"]')).toBeVisible();

  const music = page.getByRole('button', { name: 'Música' });
  await expect(music).toHaveAttribute('aria-pressed', 'false');
  await music.click();
  await expect(music).toHaveAttribute('aria-pressed', 'true');

  const layers = page.getByRole('button', { name: 'Abrir camadas' });
  await layers.focus();
  await page.keyboard.press('Enter');
  await expect(layers).toHaveAttribute('aria-pressed', 'true');

  await music.click();
  await expect(music).toHaveAttribute('aria-pressed', 'false');
  expect(problems).toEqual([]);
});

test('sem WebGL, a arte da marca ocupa o lugar da cena', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      if (String(args[0]).startsWith('webgl')) return null;
      return Reflect.apply(original, this, args);
    } as typeof original;
  });
  await page.goto('/');
  const scene = page.locator('.hero-scene');
  await scene.scrollIntoViewIfNeeded();
  await expect(scene).toHaveAttribute('data-scene', 'failed');
  await expect(scene.locator('img')).toBeVisible();
});
