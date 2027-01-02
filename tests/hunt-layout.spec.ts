import { expect, test, type Page } from '@playwright/test';

const HUNT_ID = '4d5ca707-6b50-4103-88e5-409686d4185d';

async function openHunt(page: Page, size: { width: number; height: number }) {
  await page.route(new RegExp(`/api/client/hunts/${HUNT_ID}(\\?|$)`), (route) =>
    route.fulfill({
      json: {
        id: HUNT_ID,
        name: 'Layout Hunt',
        type: 'proximity',
        proximityRadiusFt: 50,
        isCompleted: false,
        winnerId: null,
        creator: { id: 'host', name: 'Dana' },
        participants: [],
        pins: [{ id: 'pin-1', order: 0, distanceFt: 18, directionStr: 'N', objectType: 'coin', collectedByUserId: null }],
      },
    })
  );
  await page.setViewportSize(size);
  await page.goto(`/hunt/${HUNT_ID}`);
  await expect(page.getByRole('heading', { name: 'Layout Hunt' })).toBeVisible();
}

const boxes = async (page: Page) => ({
  stage: (await page.locator('.command-stage').boundingBox())!,
  rail: (await page.locator('.command-rail').boundingBox())!,
});

test.describe('Hunt page layout', () => {
  test('the map and the loot list sit side by side on a laptop', async ({ page }) => {
    await openHunt(page, { width: 1280, height: 800 });
    const { stage, rail } = await boxes(page);
    expect(stage.x).toBeLessThan(rail.x);
    expect(Math.abs(stage.y - rail.y)).toBeLessThan(50);
    expect(stage.width).toBeGreaterThan(rail.width);
  });

  test('on a phone they stack, nothing scrolls sideways and Play is on the first screen', async ({ page }) => {
    await openHunt(page, { width: 375, height: 667 });
    const { stage, rail } = await boxes(page);
    expect(rail.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    const play = (await page.getByTestId('play-in-ar-link').boundingBox())!;
    expect(play.height).toBeGreaterThanOrEqual(44);
    expect(play.y + play.height).toBeLessThanOrEqual(667);
  });

  test('the layout follows the window when it is resized', async ({ page }) => {
    await openHunt(page, { width: 1280, height: 800 });
    await page.setViewportSize({ width: 375, height: 667 });
    await expect.poll(async () => { const b = await boxes(page); return b.rail.y > b.stage.y; }).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(async () => { const b = await boxes(page); return b.rail.x > b.stage.x; }).toBe(true);
  });

  test('visitors get no host controls or owner links', async ({ page }) => {
    await openHunt(page, { width: 1280, height: 800 });
    await expect(page.getByTestId('host-start-panel')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /End Hunt/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  });
});
