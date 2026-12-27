import { test, expect, type Page } from '@playwright/test';

const HUNT_ID = '7d1f0f4e-3a55-4a0b-9d59-0c7a3d2f1b11';

async function mockHunt(page: Page, overrides: Record<string, unknown> = {}) {
  await page.route(new RegExp(`/api/client/hunts/${HUNT_ID}(\\?.*)?$`), (route) =>
    route.fulfill({
      json: {
        id: HUNT_ID,
        name: 'Oak Park Dash',
        type: 'proximity',
        proximityRadiusFt: 100,
        creator: { id: 'host-1', name: 'Jo' },
        participants: [],
        pins: [
          { id: 'p1', distanceFt: 10, directionStr: 'N', x: 0, y: 10, objectType: 'giftCard' },
          { id: 'p2', distanceFt: 30, directionStr: 'E', x: 30, y: 0, objectType: 'coin' },
        ],
        prizes: [],
        ...overrides,
      },
    })
  );
}

test.describe('Player welcome', () => {
  test.use({ viewport: { width: 390, height: 700 } });

  test('explains the hunt once, with the host note, prizes and permissions', async ({ page }) => {
    await mockHunt(page, {
      hostNote: 'Meet at the oak.\n<b>No running!</b>',
      prizeTier: 'HOST_SUPPLIED',
      prizes: [
        { pinId: 'p1', title: '$10 Coffee Card', brand: null, verificationLevel: 'UNVERIFIED', totalCount: 3, availableCount: 2 },
        { pinId: null, title: '$25 Book Card', brand: null, verificationLevel: 'UNVERIFIED', totalCount: 1, availableCount: 1 },
      ],
    });
    await page.goto(`/hunt/${HUNT_ID}/play`);

    const welcome = page.getByTestId('hunt-welcome');
    await expect(welcome.getByTestId('host-note')).toContainText('A note from Jo');
    await expect(welcome.getByTestId('host-note')).toContainText('<b>No running!</b>'); // shown as text, not HTML
    await expect(welcome).toContainText('$10 Coffee Card × 3');
    await expect(welcome).toContainText('2 of 3 left');
    await expect(welcome).toContainText('Grand prize for whoever collects the most coins');
    for (const permission of ['Location', 'Camera', 'Motion and direction']) {
      await expect(welcome.getByText(permission, { exact: true })).toBeAttached();
    }

    await page.getByTestId('hunt-welcome-continue').click();
    await expect(welcome).toBeHidden();
    await expect(page.getByTestId('ar-join-screen').getByTestId('host-note')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();
    await expect(welcome).toBeHidden();
    await page.getByTestId('ar-join-options').locator('summary').click();
    await page.getByRole('button', { name: 'How to play' }).click();
    await expect(welcome).toBeVisible();
  });

  test('a hunt with no prizes or note still says what winning means', async ({ page }) => {
    await mockHunt(page, { hostNote: null });
    await page.goto(`/hunt/${HUNT_ID}/play`);
    await expect(page.getByTestId('hunt-welcome')).toContainText('Bragging rights');
    await expect(page.getByTestId('host-note')).toHaveCount(0);
  });

  test('join screen shows a big Play button and keeps the simulator in Options', async ({ page }) => {
    await mockHunt(page);
    await page.goto(`/hunt/${HUNT_ID}/play`);
    await page.getByTestId('hunt-welcome-continue').click();

    const play = page.getByTestId('ar-join-live-btn');
    await expect(play).toBeInViewport({ ratio: 1 });
    expect((await play.boundingBox())!.height).toBeGreaterThanOrEqual(72);
    await expect(page.getByTestId('ar-permission-note')).toBeInViewport({ ratio: 1 });

    await expect(page.getByTestId('ar-join-sim-btn')).toBeHidden();
    await page.getByTestId('ar-join-options').locator('summary').click();
    await expect(page.getByTestId('ar-join-sim-btn')).toBeVisible();
  });

  test('hunt page pins a big Play button on phones without sideways scrolling', async ({ page }) => {
    await mockHunt(page);
    await page.goto(`/hunt/${HUNT_ID}`);
    await page.getByRole('button', { name: 'Look around first' }).click();

    const play = page.getByTestId('play-in-ar-link');
    await expect(play).toBeInViewport({ ratio: 1 });
    const box = (await play.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(72);
    expect(box.width).toBeGreaterThan(340);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await play.click();
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();
    await expect(page.getByTestId('hunt-welcome')).toBeHidden(); // already explained
  });
});

test('dark mode can be switched on, survives a reload, and can be switched off', async ({ page }) => {
  await page.goto('/support');
  const html = page.locator('html');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect(html).not.toHaveAttribute('data-theme', 'dark');
  const light = await background();

  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await background()).not.toBe(light);

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  expect(await background()).toBe(light);
});
