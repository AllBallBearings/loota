import { cardPayload, lootLabel } from '../src/lib/cardBrands';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'crypto';

/**
 * Writes real rows, so it only runs when PRIZE_E2E=1 and DATABASE_URL is local.
 * Needs PRIZE_ENCRYPTION_KEY and API_KEY_SECRET in the environment.
 */
const localDb = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? '');
test.skip(!process.env.PRIZE_E2E || !localDb, 'Set PRIZE_E2E=1 with a local DATABASE_URL');

const key = () => ({ 'X-API-Key': process.env.API_KEY_SECRET ?? '' });

async function player(request: APIRequestContext) {
  const res = await request.post('/api/users/register', { data: { name: 'P', deviceId: randomUUID() } });
  return (await res.json()).userId as string;
}

async function hunt(request: APIRequestContext, pins: object[], extra: object = {}) {
  const creatorId = randomUUID();
  const res = await request.post('/api/hunts', {
    data: {
      type: 'proximity',
      creatorId,
      creatorPhone: creatorId,
      creatorEmail: `${creatorId}@example.test`,
      pins,
      ...extra,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { huntId: id, hostToken } = (await res.json()) as { huntId: string; hostToken: string };
  const data = await (await request.get(`/api/client/hunts/${id}`)).json();
  return { id, creatorId, hostToken, pinIds: data.pins.map((p: { id: string }) => p.id) as string[] };
}

/** Makes this browser the one that published the hunt. */
const hostOn = (page: Page, h: { id: string; hostToken: string }) =>
  page.addInitScript(
    (hunts) => localStorage.setItem('loota_host_hunts', JSON.stringify(hunts)),
    [{ id: h.id, name: 'Mine', createdAt: new Date().toISOString(), token: h.hostToken }]
  );

const collect = (request: APIRequestContext, huntId: string, pinId: string, userId: string, extra: object = {}) =>
  request.post(`/api/hunts/${huntId}/pins/${pinId}/collect`, {
    headers: key(),
    data: { collectedByUserId: userId, ...extra },
  });

test('multi-collect pin: three unique players, no repeats, no fourth', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N', maxCollections: 3 }]);
  const players = await Promise.all([0, 1, 2, 3].map(() => player(request)));
  expect((await collect(request, h.id, h.pinIds[0], players[0])).status()).toBe(200);
  const repeat = await collect(request, h.id, h.pinIds[0], players[0]);
  expect(repeat.status()).toBe(409);
  expect((await repeat.json()).code).toBe('ALREADY_COLLECTED_BY_USER');
  expect((await collect(request, h.id, h.pinIds[0], players[1])).status()).toBe(200);
  const third = await (await collect(request, h.id, h.pinIds[0], players[2])).json();
  expect(third).toMatchObject({ remainingOnPin: 0, huntCompleted: true, winnerId: players[0] });
  const fourth = await collect(request, h.id, h.pinIds[0], players[3]);
  expect((await fourth.json()).code).toBe('HUNT_OVER');
});

test('simultaneous collects never exceed capacity', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N', maxCollections: 2 }]);
  const players = await Promise.all([0, 1, 2, 3, 4].map(() => player(request)));
  const results = await Promise.all(players.map((p) => collect(request, h.id, h.pinIds[0], p)));
  expect(results.map((r) => r.status()).sort()).toEqual([200, 200, 409, 409, 409]);
});

test('per-player cap applies to gift cards but not coins', async ({ request }) => {
  const pin = (objectType: string) => ({ distanceFt: 5, directionStr: 'N', objectType });
  const h = await hunt(request, [pin('giftCard'), pin('giftCard'), pin('coin'), pin('coin')], {
    collectionLimits: [{ objectType: 'giftCard', maxPerPlayer: 1 }],
  });
  const p = await player(request);
  expect((await collect(request, h.id, h.pinIds[0], p)).status()).toBe(200);
  const second = await collect(request, h.id, h.pinIds[1], p);
  expect((await second.json()).code).toBe('PLAYER_TYPE_LIMIT_REACHED');
  expect((await collect(request, h.id, h.pinIds[2], p)).status()).toBe(200);
  expect((await collect(request, h.id, h.pinIds[3], p)).status()).toBe(200);
});

test('host-supplied hunt stops at 50 players, including collect without join', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N', objectType: 'giftCard' }], {
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Card', payload: { code: 'CAP' } }],
  });
  const players = await Promise.all(Array.from({ length: 52 }, () => player(request)));
  const joins = await Promise.all(
    players.slice(0, 51).map((userId) =>
      request.post(`/api/client/hunts/${h.id}/participants`, { data: { userId } })
    )
  );
  expect(joins.filter((r) => r.status() === 201)).toHaveLength(50);
  const late = await collect(request, h.id, h.pinIds[0], players[51]);
  expect((await late.json()).code).toBe('HUNT_FULL');
});

test('gift card code is revealed only to its claimant', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N', objectType: 'giftCard' }], {
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Card', payload: { code: 'TOP-SECRET' } }],
  });
  const [winner, other] = [await player(request), await player(request)];
  const tokenFor = async (userId: string) =>
    (await (await request.post(`/api/client/hunts/${h.id}/participants`, { data: { userId } })).json()).playerToken;
  const winnerToken = await tokenFor(winner);
  const otherToken = await tokenFor(other);

  const result = await (await collect(request, h.id, h.pinIds[0], winner)).json();
  expect(result.claimedPrize.revealPayload.code).toBe('TOP-SECRET');

  const publicView = await (await request.get(`/api/client/hunts/${h.id}?userId=${winner}`)).text();
  expect(publicView).not.toContain('TOP-SECRET');
  expect(publicView).not.toContain('encryptedPayload');

  const reveal = (userId: string, token?: string) =>
    request.get(`/api/prizes/${result.claimedPrize.id}/reveal?userId=${userId}`, {
      headers: token ? { 'X-Player-Token': token } : {},
    });
  expect((await reveal(winner)).status()).toBe(403);
  expect((await reveal(winner, otherToken)).status()).toBe(403);
  expect((await reveal(other, otherToken)).status()).toBe(403);
  expect((await (await reveal(winner, winnerToken)).json()).revealPayload.code).toBe('TOP-SECRET');

  // Reset returns the card to the pool.
  const reset = await request.post(`/api/client/hunts/${h.id}/reset`, {
    headers: { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' },
    data: { userId: h.creatorId, resetPins: true, clearParticipants: false },
  });
  expect(reset.status()).toBe(200);
  expect((await reveal(winner, winnerToken)).status()).toBe(403);
});

test('family hunt: 25 players, one card each, codes unlock at the end, coins decide the grand prize', async ({ request }) => {
  const pin = (objectType: string) => ({ distanceFt: 5, directionStr: 'N', objectType });
  const h = await hunt(request, [pin('giftCard'), pin('giftCard'), pin('coin'), pin('coin'), pin('coin'), pin('coin')], {
    prizeTier: 'HOST_SUPPLIED',
    collectionLimits: [{ objectType: 'giftCard', maxPerPlayer: 1 }],
    prizes: [
      { pinIndex: 0, title: 'Card A', payload: { code: 'CARD-A' } },
      { pinIndex: 1, title: 'Card B', payload: { code: 'CARD-B' } },
      { title: 'Most coins', payload: { code: 'GRAND' } },
    ],
  });
  const players = await Promise.all(Array.from({ length: 25 }, () => player(request)));
  const tokens: string[] = [];
  for (const userId of players) {
    const join = await request.post(`/api/client/hunts/${h.id}/participants`, { data: { userId } });
    expect(join.status()).toBe(201);
    tokens.push((await join.json()).playerToken);
  }
  const prizes = async (i: number) =>
    (await (
      await request.get(`/api/hunts/${h.id}/my-prizes?userId=${players[i]}`, {
        headers: { 'X-Player-Token': tokens[i] },
      })
    ).json()) as { title: string; locked?: boolean; revealPayload?: { code: string } }[];

  // Everyone goes for the first card at once.
  const rush = await Promise.all(players.map((p) => collect(request, h.id, h.pinIds[0], p)));
  const statuses = rush.map((r) => r.status());
  expect(statuses.filter((s) => s === 200)).toHaveLength(1);
  expect(statuses.filter((s) => s === 409)).toHaveLength(24);
  const first = statuses.indexOf(200);
  expect((await rush[first].json()).claimedPrize).toMatchObject({ locked: true });
  expect((await prizes(first))[0].revealPayload).toBeUndefined();

  const [second, coiner] = [(first + 1) % 25, (first + 2) % 25];
  const extra = await collect(request, h.id, h.pinIds[1], players[first]);
  expect((await extra.json()).code).toBe('PLAYER_TYPE_LIMIT_REACHED');
  expect((await collect(request, h.id, h.pinIds[1], players[second])).status()).toBe(200);

  // The card winner also takes the most coins, so the grand prize passes to the next player.
  for (const i of [2, 3, 4]) expect((await collect(request, h.id, h.pinIds[i], players[first])).status()).toBe(200);
  expect((await collect(request, h.id, h.pinIds[5], players[coiner])).status()).toBe(200);
  // ^ last pin: the hunt completes on its own.
  expect(await prizes(first)).toMatchObject([{ revealPayload: { code: 'CARD-A' } }]);
  expect(await prizes(second)).toMatchObject([{ revealPayload: { code: 'CARD-B' } }]);
  expect(await prizes(coiner)).toMatchObject([{ revealPayload: { code: 'GRAND' } }]);
});

test('host can end a hunt with loot left, only with the admin key', async ({ request }) => {
  const pin = { distanceFt: 5, directionStr: 'N', objectType: 'giftCard' };
  const h = await hunt(request, [pin, pin], {
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Card', payload: { code: 'EARLY' } }],
  });
  const winner = await player(request);
  const result = await (await collect(request, h.id, h.pinIds[0], winner)).json();
  expect(result.claimedPrize.locked).toBe(true);

  const admin = process.env.ADMIN_ACCESS_KEY ? { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY } : undefined;
  if (admin) {
    expect((await request.post(`/api/hunts/${h.id}/end`)).status()).toBe(403);
    expect((await request.delete(`/api/hunts/${h.id}`)).status()).toBe(403);
    const reset = await request.post(`/api/client/hunts/${h.id}/reset`, {
      data: { userId: h.creatorId, resetPins: true, clearParticipants: false },
    });
    expect(reset.status()).toBe(403);
  }
  expect((await request.post(`/api/hunts/${h.id}/end`, { headers: admin })).status()).toBe(200);
  const reveal = await request.get(`/api/prizes/${result.claimedPrize.id}/reveal?userId=${winner}`, {
    headers: { 'X-Player-Token': result.claimedPrize.revealToken },
  });
  expect((await reveal.json()).revealPayload.code).toBe('EARLY');
  const late = await collect(request, h.id, h.pinIds[1], await player(request));
  expect((await late.json()).code).toBe('HUNT_OVER');
});

test('only the admin key can remove a player through the website', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N' }]);
  const userId = await player(request);
  const url = `/api/client/hunts/${h.id}/participants`;
  expect((await request.post(url, { data: { userId } })).status()).toBe(201);

  const remove = (headers?: Record<string, string>) => request.delete(`${url}?userId=${userId}`, { headers });
  expect((await remove()).status()).toBe(401);
  expect((await remove({ 'X-Admin-Key': 'wrong' })).status()).toBe(401);
  expect((await request.post(url, { data: { userId } })).status()).toBe(409);
  expect((await remove({ 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' })).status()).toBe(200);
});

test('a waiting hunt hides its loot and refuses collects until the host starts it', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N' }], { manualStart: true });
  const view = async () => (await request.get(`/api/client/hunts/${h.id}`)).json();
  expect(await view()).toMatchObject({ awaitingStart: true, pins: [], pinCount: 1, startsAt: null });

  expect((await request.post(`/api/hunts/${h.id}/start`)).status()).toBe(403);
  const userId = await player(request);
  expect((await request.post(`/api/client/hunts/${h.id}/participants`, { data: { userId } })).status()).toBe(201);
  expect((await view()).awaitingStart).toBe(true);

  const admin = { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' };
  expect((await request.post(`/api/hunts/${h.id}/start`, { headers: admin })).status()).toBe(200);
  const live = await view();
  expect(live.awaitingStart).toBe(false);
  expect(live.pins).toHaveLength(1);
  expect((await collect(request, h.id, live.pins[0].id, userId)).status()).toBe(200);
});

test('a scheduled hunt opens by itself and rejects bad start times', async ({ request }) => {
  const pins = [{ distanceFt: 5, directionStr: 'N' }];
  const soon = new Date(Date.now() + 4000).toISOString();
  const h = await hunt(request, pins, { startsAt: soon });
  const before = await (await request.get(`/api/client/hunts/${h.id}`)).json();
  expect(before).toMatchObject({ awaitingStart: true, pins: [], startsAt: soon });
  expect(before.startsInMs).toBeGreaterThan(0);

  await expect
    .poll(async () => (await (await request.get(`/api/client/hunts/${h.id}`)).json()).pins.length, { timeout: 15000 })
    .toBe(1);

  for (const bad of [{ startsAt: '2020-01-01T00:00:00Z' }, { startsAt: 'soon' }, { startInMinutes: -5 }]) {
    const creatorId = randomUUID();
    const res = await request.post('/api/hunts', {
      data: { type: 'proximity', creatorId, creatorPhone: creatorId, creatorEmail: `${creatorId}@example.test`, pins, ...bad },
    });
    expect(res.status()).toBe(400);
  }
});

test('players wait in the lobby until looting commences', async ({ page, request }) => {
  const h = await hunt(request, [{ distanceFt: 10, directionStr: 'N', x: 0, y: 10 }], {
    manualStart: true,
  });
  await page.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
  await page.goto(`/hunt/${h.id}/play`);
  await page.getByTestId('ar-join-name').fill('Lobby Player');
  await page.locator('input[type="tel"]').fill(`555${String(Date.now()).slice(-7)}`);
  await page.getByTestId('ar-options').click();
  await page.getByTestId('ar-join-sim-btn').click();
  await expect(page.getByTestId('ar-lobby')).toContainText('Waiting for the host');

  const host = await page.context().newPage();
  await hostOn(host, h);
  await host.goto(`/hunt/${h.id}`);
  await host.getByRole('button', { name: 'Commence Looting' }).click();
  await expect(host.getByTestId('host-start-panel')).toBeHidden();
  await page.bringToFront();
  await expect(page.getByTestId('ar-lobby')).toBeHidden({ timeout: 15000 });
});

test('the host can move, add and remove pins only before the start', async ({ page, request }) => {
  const pin = (y: number, objectType = 'coin') => ({ distanceFt: y, directionStr: 'N', x: 0, y, objectType });
  const h = await hunt(request, [pin(10, 'giftCard'), pin(20)], {
    manualStart: true,
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Card', payload: { code: 'KEEP' } }],
  });
  const admin = { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' };
  const url = `/api/hunts/${h.id}/pins`;
  expect((await request.get(url)).status()).toBe(403);
  expect((await request.put(url, { data: { pins: [pin(5)] } })).status()).toBe(403);

  const [card, coin] = (await (await request.get(url, { headers: admin })).json()).pins;
  expect(card.hasPrize).toBe(true);
  const dropCard = await request.put(url, { headers: admin, data: { pins: [coin] } });
  expect((await dropCard.json()).code).toBe('PIN_HAS_PRIZE');

  // Through the screen: move the card, remove the old coin, add a new one.
  await hostOn(page, h);
  await page.goto(`/hunt/${h.id}`);
  await page.getByRole('button', { name: 'Edit Pins' }).click();
  const editor = page.getByTestId('pin-editor');
  const dish = editor.locator('#proximity-circle');
  const box = async () => (await dish.boundingBox())!;
  await expect(editor.getByRole('button', { name: 'Remove pin 1' })).toBeDisabled();
  await editor.getByRole('button', { name: 'Move' }).first().click();
  await dish.click({ position: { x: (await box()).width * 0.75, y: (await box()).height / 2 } });
  await editor.getByRole('button', { name: 'Remove pin 2' }).click();
  await dish.click({ position: { x: (await box()).width / 2, y: (await box()).height * 0.75 } });
  await editor.getByRole('button', { name: 'Save Pins' }).click();
  await expect(editor).toBeHidden();

  const saved = (await (await request.get(url, { headers: admin })).json()).pins;
  expect(saved).toHaveLength(2);
  expect(saved[0]).toMatchObject({ id: card.id, hasPrize: true });
  expect(saved[0].directionStr).not.toBe('N');
  expect(saved[1].id).not.toBe(coin.id);

  await request.post(`/api/hunts/${h.id}/start`, { headers: admin });
  const late = await request.put(url, { headers: admin, data: { pins: saved } });
  expect((await late.json()).code).toBe('HUNT_STARTED');
});

test('a host who already played can still create a hunt with their own phone', async ({ request }) => {
  const phone = String(Date.now()).slice(-10);
  await request.post('/api/users/register', { data: { name: 'Me', phone, deviceId: randomUUID() } });
  const res = await request.post('/api/hunts', {
    data: {
      type: 'proximity',
      creatorId: randomUUID(),
      creatorPhone: phone,
      creatorEmail: `${phone}@example.test`,
      pins: [{ distanceFt: 5, directionStr: 'N' }],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
});

test('studio publishes a gift card hunt and the player sees the code on collect', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Proximity', exact: true }).click();
  await page.getByRole('button', { name: 'Gift Card', exact: true }).click();
  const radar = page.locator('.canvas__proximity-frame svg, .canvas__proximity-frame > *').first();
  const box = (await radar.boundingBox())!;
  await radar.click({ position: { x: box.width / 2, y: box.height / 2 - 30 } });

  await page.locator('#hunt-name').fill('UI Prize Hunt');
  await page.locator('#user-name').fill('Host');
  await page.getByRole('button', { name: /Winner Contact/ }).click();
  const unique = Date.now().toString();
  await page.locator('#creator-phone').fill(unique);
  await page.locator('#creator-email').fill(`${unique}@example.test`);
  await page.getByRole('button', { name: /Prizes & Limits/ }).click();
  await page.locator('#prize-tier').selectOption('HOST_SUPPLIED');
  const brand = page.getByRole('combobox', { name: 'Pin 1 card brand' });
  await brand.click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
    'Any gift card', 'Amazon', 'Chipotle', 'DoorDash', 'Lego', 'Mastercard', 'Starbucks', 'Target', 'Visa',
  ]);
  await brand.fill('star');
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['Starbucks']);
  await brand.press('Enter');
  await expect(brand).toHaveValue('Starbucks');
  await page.getByLabel('Pin 1 codes').fill('UI-CODE-42');

  const created = page.waitForResponse((r) => r.url().endsWith('/api/hunts') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Drop Hunt Live' }).click();
  expect((await created).status()).toBe(201);

  // A pin placed straight ahead so the simulator can summon it without walking.
  const h = await hunt(request, [{ distanceFt: 10, directionStr: 'N', x: 0, y: 10, objectType: 'giftCard' }], {
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: '$10 Coffee Card', payload: { code: 'PLAYER-CODE-7' } }],
  });
  await page.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
  await page.goto(`/hunt/${h.id}/play?mode=simulator`);
  await expect(page.getByTestId('ar-prize-tier')).toHaveText('Host-Supplied (Unverified)');
  await page.getByTestId('ar-join-name').fill('Scout');
  await page.getByTestId('ar-join-phone').fill(unique.slice(-10));
  await page.getByTestId('ar-options').click();
  await page.getByTestId('ar-join-sim-btn').click();
  await expect(page.getByTestId('ar-summon-button')).toBeVisible({ timeout: 10000 });
  await page.keyboard.down('Space');
  await expect(page.getByTestId('prize-code').first()).toHaveText('PLAYER-CODE-7', { timeout: 15000 });
  await page.keyboard.up('Space');
});

test('new players see how to play, the host note and what to allow', async ({ page, request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N', objectType: 'giftCard' }], {
    manualStart: true,
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Card', payload: { code: 'X' } }, { title: 'Big Grand Card', payload: { code: 'Y' } }],
    hostNote: '  Stay in the yard!  ',
  });
  await page.goto(`/hunt/${h.id}/play`);
  const howto = page.getByTestId('how-to-play');
  await expect(howto).toContainText('Stay in the yard!');
  await expect(howto).toContainText('Grand prize for the most coins: Big Grand Card');
  await expect(howto).toContainText('location, camera, and motion');
  await howto.getByRole('button', { name: /Got it/ }).click();
  await expect(howto).toBeHidden();
  await expect(page.getByTestId('ar-host-note')).toContainText('Stay in the yard!');
  await expect(page.getByTestId('ar-join-sim-btn')).toBeHidden();

  await page.reload();
  await expect(page.getByTestId('ar-join-screen')).toBeVisible();
  await expect(howto).toBeHidden();
  await page.getByTestId('ar-options').click();
  await page.getByRole('button', { name: /Dark mode/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the host can rebrand gift cards and replace codes before the start', async ({ request }) => {
  const pin = { distanceFt: 5, directionStr: 'N', x: 0, y: -10, objectType: 'giftCard', cardBrand: 'target' };
  const h = await hunt(request, [pin], {
    manualStart: true,
    prizeTier: 'HOST_SUPPLIED',
    prizes: [{ pinIndex: 0, title: 'Target Card', brand: 'Target', payload: { code: 'OLD-CODE' } }],
  });
  const admin = { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' };
  const url = `/api/hunts/${h.id}/pins`;

  const before = await (await request.get(url, { headers: admin })).json();
  expect(before.pins[0]).toMatchObject({ cardBrand: 'target', codeCount: 1 });
  expect(JSON.stringify(before)).not.toContain('OLD-CODE');

  const [card] = before.pins;
  const tooMany = await request.put(url, { headers: admin, data: { pins: [{ ...card, codes: ['a', 'b'] }] } });
  expect(tooMany.status()).toBe(400);
  const saved = await request.put(url, {
    headers: admin,
    data: { pins: [{ ...card, cardBrand: 'visa', prizeTitle: '$25 Visa', codes: ['NEW-CODE'] }] },
  });
  expect(saved.status(), await saved.text()).toBe(200);

  // Saving again without codes keeps them
  const after = await (await request.get(url, { headers: admin })).json();
  expect(after.pins[0]).toMatchObject({ cardBrand: 'visa', prizeTitle: '$25 Visa', codeCount: 1 });
  expect((await request.put(url, { headers: admin, data: { pins: after.pins } })).status()).toBe(200);

  await request.post(`/api/hunts/${h.id}/start`, { headers: admin });
  const winner = await player(request);
  const { playerToken } = await (
    await request.post(`/api/client/hunts/${h.id}/participants`, { data: { userId: winner } })
  ).json();
  const result = await (await collect(request, h.id, card.id, winner)).json();
  await request.post(`/api/hunts/${h.id}/end`, { headers: admin });
  const reveal = await request.get(`/api/prizes/${result.claimedPrize.id}/reveal?userId=${winner}`, {
    headers: { 'X-Player-Token': playerToken },
  });
  expect(await reveal.text()).toContain('NEW-CODE');
});

test('a surprise hunt never tells players the card type or amount', async ({ request }) => {
  const h = await hunt(
    request,
    [{ distanceFt: 5, directionStr: 'N', objectType: 'giftCard', cardBrand: 'starbucks' }],
    {
      hideCardBrands: true,
      prizeTier: 'HOST_SUPPLIED',
      prizes: [{ pinIndex: 0, title: '$25 Starbucks', brand: 'Starbucks', payload: { code: 'SHH' } }],
    }
  );
  const res = await request.get(`/api/client/hunts/${h.id}`);
  const body = await res.text();
  expect(body).not.toMatch(/starbucks|\$25/i);
  expect(JSON.parse(body).prizes[0].title).toBe('Gift Card');

  const admin = { 'X-Admin-Key': process.env.ADMIN_ACCESS_KEY ?? '' };
  const host = await (await request.get(`/api/hunts/${h.id}/pins`, { headers: admin })).json();
  expect(host).toMatchObject({ hideCardBrands: true, pins: [{ cardBrand: 'starbucks' }] });

  // Two pins would keep the hunt open; with one, collecting ends it and reveals the card.
  const result = await (await collect(request, h.id, h.pinIds[0], await player(request))).json();
  expect(result.claimedPrize).toMatchObject({ title: '$25 Starbucks', revealPayload: { code: 'SHH' } });
});

test('loot labels name the card type and fall back to a generic card', () => {
  expect(lootLabel({ objectType: 'giftCard', cardBrand: 'lego' })).toBe('Lego Gift Card');
  expect(lootLabel({ objectType: 'giftCard', cardBrand: null })).toBe('Gift Card');
  expect(lootLabel({ objectType: 'coin' })).toBe('Gold Coin');
});

test('a typed card keeps its PIN/CVV and expiry', () => {
  expect(cardPayload('4111 1111\t123\t08/29')).toEqual({ code: '4111 1111', pin: '123', notes: 'Expires 08/29' });
  expect(cardPayload('https://example.com/claim')).toEqual({ claimUrl: 'https://example.com/claim' });
});

test('entering a card turns a For Fun hunt into a gift card hunt', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Proximity', exact: true }).click();
  await page.getByRole('button', { name: 'Gift Card', exact: true }).click();
  const radar = page.locator('.canvas__proximity-frame svg, .canvas__proximity-frame > *').first();
  const box = (await radar.boundingBox())!;
  await radar.click({ position: { x: box.width / 2, y: box.height / 2 - 30 } });

  await page.getByRole('button', { name: /Prizes & Limits/ }).click();
  await page.getByLabel('Pin 1 codes').fill('CARD-1');
  await expect(page.locator('#prize-tier')).toHaveValue('HOST_SUPPLIED');
  await expect(page.locator('#max-gift')).toHaveValue('1');
  await page.getByLabel('Pin 1 PIN or CVV').fill('123');
  await expect(page.getByLabel('Pin 1 codes')).toHaveValue('CARD-1');
});

test('a waiting hunt page centers on the player and offers My GPS', async ({ page, request, context }) => {
  const h = await hunt(request, [{ lat: 40.1, lng: -74.1 }], { type: 'geolocation', manualStart: true });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 35.672, longitude: -78.7518 });
  // A desktop visitor who was never asked: the page must still ask and center on load.
  await page.addInitScript(() => {
    navigator.permissions.query = async () => ({ state: 'prompt' }) as PermissionStatus;
  });
  // Just enough of Google Maps to record where the map is pointed.
  await page.route(/maps\.googleapis\.com\/maps\/api\/js/, (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        class Shape { setMap() {} setPosition() {} setCenter() {} setRadius() {} addListener() {} set() {} get() {} }
        window.google = { maps: {
          Map: class {
            constructor(_el, o) { window.__center = o.center; }
            setCenter(c) { window.__center = c; }
            panTo(c) { window.__center = c; }
            setZoom() {} getZoom() { return 18; } setMapTypeId() {} setOptions() {} fitBounds() {} addListener() {}
          },
          Marker: Shape, Circle: Shape, InfoWindow: Shape,
          LatLng: class {}, LatLngBounds: class { extend() {} }, Point: class {},
          MapTypeId: {}, SymbolPath: {}, event: { trigger() {}, addListenerOnce() {} },
        } };
      `,
    })
  );
  await page.goto(`/hunt/${h.id}`);
  const center = () => page.evaluate(() => (window as unknown as { __center?: object }).__center);
  await expect.poll(center).toEqual({ lat: 35.672, lng: -78.7518 });

  await context.setGeolocation({ latitude: 35.68, longitude: -78.76 });
  await page.getByTestId('hunt-my-gps-btn').click();
  await expect.poll(center).toEqual({ lat: 35.68, lng: -78.76 });
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.screenshot({ path: process.env.SHOT });
  }
});

test('only the browser that published a hunt, or the admin, can run it', async ({ request }) => {
  const pins = [{ distanceFt: 5, directionStr: 'N' }];
  const mine = await hunt(request, pins, { manualStart: true });
  const other = await hunt(request, pins, { manualStart: true });
  const token = { 'X-Host-Token': mine.hostToken };
  const start = (headers?: Record<string, string>) => request.post(`/api/hunts/${mine.id}/start`, { headers });

  expect((await start()).status()).toBe(403);
  // Creator IDs are public, and another host's token is for another hunt.
  expect((await start({ 'X-Host-Token': mine.creatorId })).status()).toBe(403);
  expect((await start({ 'X-Host-Token': other.hostToken })).status()).toBe(403);
  for (const action of ['end', 'reset']) {
    const res = await request.post(`/api/hunts/${mine.id}/${action}`, {
      data: { userId: mine.creatorId, resetPins: true, clearParticipants: true },
    });
    expect(res.status(), action).toBe(403);
  }
  expect((await request.delete(`/api/hunts/${mine.id}`, { headers: key() })).status()).toBe(403);

  expect((await start(token)).status()).toBe(200);
  const seen = async (headers?: Record<string, string>) =>
    (await request.get(`/api/client/hunts/${mine.id}`, { headers })).json();
  expect((await seen()).canManage).toBe(false);
  expect((await seen(token)).canManage).toBe(true);
  expect((await request.post(`/api/hunts/${mine.id}/end`, { headers: token })).status()).toBe(200);
});

test('the winner\'s contact details go to the host and nobody else', async ({ request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N' }]);
  const phone = String(Date.now()).slice(-10);
  const reg = await request.post('/api/users/register', { data: { name: 'Winner', phone, deviceId: randomUUID() } });
  await collect(request, h.id, h.pinIds[0], (await reg.json()).userId);

  const view = async (headers?: Record<string, string>, query = '') =>
    (await request.get(`/api/client/hunts/${h.id}${query}`, { headers })).json();
  expect((await view({ 'X-Host-Token': h.hostToken })).winnerContact?.phone).toContain(phone);
  expect(JSON.stringify(await view())).not.toContain(phone);
  // Claiming to be the host by their public ID is not enough.
  expect((await view(undefined, `?userId=${h.creatorId}`)).winnerContact).toBeFalsy();
});

test('the studio lists this host\'s hunts and never shows another host\'s details', async ({ browser, request }) => {
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N' }], { name: 'Hunt I made' });
  const mine = await (await browser.newContext()).newPage();
  await hostOn(mine, h);
  await mine.goto('/');
  const list = mine.getByTestId('my-hunts');
  await list.locator('summary').click();
  await expect(list.getByRole('link', { name: /Mine/ })).toHaveAttribute('href', `/hunt/${h.id}`);

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto('/');
  await expect(stranger.locator('#user-name')).toHaveValue('');
  await expect(stranger.getByTestId('my-hunts')).toHaveCount(0);
  await stranger.getByRole('button', { name: /Winner Contact/ }).click();
  await expect(stranger.locator('#creator-phone')).toHaveValue('');
  await expect(stranger.locator('#creator-email')).toHaveValue('');
});

test('the owner can find, start and end a hunt from the dashboard on a phone', async ({ browser, request }) => {
  const name = `Dash ${randomUUID().slice(0, 8)}`;
  const h = await hunt(request, [{ distanceFt: 5, directionStr: 'N' }], { name, manualStart: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const overview = (headers?: Record<string, string>) => request.get('/api/admin/overview', { headers });
  expect((await overview()).status()).toBe(401);

  await page.goto('/admin');
  await page.locator('input[type="password"]').fill(process.env.ADMIN_ACCESS_KEY ?? '');
  await page.keyboard.press('Enter');
  await page.getByLabel('Search hunts').fill(name);
  const row = page.locator('.hunt-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Not started');
  await row.click();
  for (const label of ['Start now', 'End hunt']) {
    await page.getByRole('button', { name: label }).click();
    await page.getByRole('dialog').getByRole('button', { name: label === 'Start now' ? 'Start hunt' : label }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await expect(page.getByRole('button', { name: 'End hunt' })).toHaveCount(0);
  expect((await (await request.get(`/api/client/hunts/${h.id}`)).json()).isCompleted).toBe(true);
  await page.getByRole('button', { name: 'Back to hunts' }).click();
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await context.close();
});
