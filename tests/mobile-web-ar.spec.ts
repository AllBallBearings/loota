import { test, expect, type Page } from '@playwright/test';
import { magneticDeclinationDeg } from '../src/lib/ar/magneticDeclination';

/** Phone compasses report magnetic north, so the fake phones below have to as well. */
const useMagneticCompass = (page: Page, lat: number, lng: number) =>
  page.addInitScript((deg) => Object.assign(window, { __declinationDeg: deg }), magneticDeclinationDeg(lat, lng));

// The how-to-play overlay has its own test; skip it here.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
});

test.describe('Loota Mobile Web AR', () => {
  test('GET /api/config/experience returns Trailhead Arcade tokens and AR config', async ({
    request,
  }) => {
    const res = await request.get('/api/config/experience');
    expect(res.ok()).toBeTruthy();
    const json = await res.json();
    expect(json.designTokens.themeName).toBe('Trailhead Arcade');
    expect(json.designTokens.colors.blaze).toBe('#F5333F');
    expect(json.arGameplay.gameplay.focusRangeMeters).toBe(5);
    expect(json.arGameplay.tracking.localLockRadiusMeters).toBe(15);
  });

  test('/ar-lab launches 3D Simulator, locks onto nearby coin, and collects via Hold-to-Summon', async ({
    page,
  }) => {
    await page.goto('/ar-lab');
    await expect(page.getByTestId('ar-lab-setup')).toBeVisible();

    await page.getByTestId('ar-lab-launch-sim').click();
    await expect(page.getByTestId('ar-lab-active')).toBeVisible();
    await expect(page.getByTestId('ar-viewport')).toBeVisible();
    await expect(page.getByTestId('ar-collected-count')).toHaveText('0');
    await expect(page.getByTestId('ar-remaining-count')).toHaveText('4');

    // Pin #1 is 12 ft (3.65m) straight North — within 5m focus range and centered in screen!
    const summonBtn = page.getByTestId('ar-summon-button');
    await expect(summonBtn).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('ar-edge-glow')).toBeVisible();

    // Hold Spacebar (or pointer down) to summon until auto-collect (< 0.8m)
    await page.keyboard.down('Space');
    await expect(page.getByTestId('ar-collected-count')).toHaveText('1', { timeout: 10000 });
    await page.keyboard.up('Space');

    await expect(page.getByTestId('ar-remaining-count')).toHaveText('3');

    await page.getByTestId('ar-menu-btn').click();
    await page.getByTestId('ar-recenter-btn').click();
    await page.getByTestId('ar-realign-snap-btn').click();
    await page.getByRole('button', { name: 'Close alignment panel' }).click();
    await expect(page.getByTestId('ar-collected-count')).toHaveText('0');
    await expect(summonBtn).toBeVisible();

    // Open AR Tools & Debug submenu inside unified Menu and verify controls
    await page.getByTestId('ar-menu-btn').click();
    await page.getByTestId('ar-debug-toggle').click();
    await expect(page.getByTestId('ar-debug-panel')).toBeVisible();
  });

  test('/hunt/[huntId]/play full join -> simulator collect -> victory podium flow', async ({
    page,
  }) => {
    const mockHuntId = '11111111-1111-4111-8111-111111111111';
    const mockPinId = '22222222-2222-4222-8222-222222222222';
    const mockUserId = '33333333-3333-4333-8333-333333333333';
    let pinCollected = false;
    let attempts = 0;

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({
        status: 201,
        json: { message: 'Registered', userId: mockUserId },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`),
      async (route) => {
        await route.fulfill({
          status: 200,
          json: {
            id: mockHuntId,
            name: 'Trailhead Test Drop',
            type: 'proximity',
            proximityRadiusFt: 50,
            isCompleted: pinCollected,
            winnerId: pinCollected ? mockUserId : null,
            creator: { id: 'host-1', name: 'Jared' },
            creatorContact: pinCollected
              ? { phone: '5551234567', email: 'host@loota.fun', preferred: 'phone' }
              : undefined,
            participants: [],
            pins: [
              {
                id: mockPinId,
                order: 0,
                distanceFt: 10,
                directionStr: 'N',
                objectType: 'giftCard',
                collectedByUserId: pinCollected ? mockUserId : null,
                collectedByUser: pinCollected ? { id: mockUserId, name: 'Scout' } : null,
              },
            ],
          },
        });
      }
    );

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-1' },
        });
      }
    );

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/pins/${mockPinId}/collect`),
      async (route) => {
        if (++attempts === 1) {
          await route.fulfill({ status: 503, json: { message: 'Temporary failure' } });
          return;
        }
        pinCollected = true;
        await route.fulfill({
          status: 200,
          json: {
            message: 'Pin collected successfully',
            pinId: mockPinId,
            remainingPins: 0,
            huntCompleted: true,
            winnerId: mockUserId,
          },
        });
      }
    );

    await page.goto(`/hunt/${mockHuntId}/play?mode=simulator`);
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();

    // Validation check: short phone should show error
    await page.getByTestId('ar-join-name').fill('Scout');
    await page.getByTestId('ar-join-phone').fill('555');
    await page.getByTestId('ar-options').click();
    await page.getByTestId('ar-join-sim-btn').click();
    await expect(page.getByTestId('ar-join-error')).toBeVisible();

    // Valid 10-digit phone enters simulator
    await page.getByTestId('ar-join-phone').fill('5551234567');
    await page.getByTestId('ar-join-sim-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    // Gift Card is 10 ft straight ahead — summon it to win!
    await expect(page.getByTestId('ar-summon-button')).toBeVisible({ timeout: 8000 });
    await page.keyboard.down('Space');
    await expect(page.getByText(/Could not save loot/)).toBeVisible({ timeout: 10000 });
    await page.keyboard.up('Space');
    await expect(page.getByTestId('ar-remaining-count')).toHaveText('1');
    await expect(page.getByTestId('ar-summon-button')).toBeVisible();
    await page.keyboard.down('Space');
    await expect(page.getByTestId('ar-victory-screen')).toBeVisible({ timeout: 10000 });
    await page.keyboard.up('Space');

    // Verify winner contact card appears
    await expect(page.getByTestId('ar-winner-contact')).toBeVisible();
  });

  test('/ar-lab 8th Wall SLAM fills mobile viewport, clears color buffer before camera draw, and preserves HUD z-order across resizes', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();

    // Provide a faithful XR8 runtime stub mirroring @8thwall/engine-binary's pipeline order,
    // Threejs setSize(w, h) inline style mutation, and Z() canvas-size tracking.
    await page.addInitScript(() => {
      type PipelineMod = {
        name: string;
        onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
        onStart?: (args: { canvas: HTMLCanvasElement; canvasWidth: number; canvasHeight: number }) => void;
        onCanvasSizeChange?: (args: { canvasWidth: number; canvasHeight: number }) => void;
        onUpdate?: (frame: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
        onRender?: () => void;
        onDetach?: () => void;
      };

      const state = {
        moduleNames: [] as string[],
        fullWindowCanvasUsed: false,
        preClearCount: 0,
        trackingStatus: 'LIMITED',
        glTextureViewport: { width: 0, height: 0 },
        mutatedCanvasInsideSizeChange: false,
        runCanvasWidth: 0,
        runCanvasHeight: 0,
      };
      (window as unknown as Record<string, unknown>).__xr8TestState = state;

      let modules: PipelineMod[] = [];
      let rafId = 0;
      let activeCanvas: HTMLCanvasElement | null = null;
      let lastTrackedW = -1;
      let lastTrackedH = -1;
      let threeScene: {
        scene: unknown;
        camera: unknown;
        renderer: {
          toneMapping: number;
          toneMappingExposure: number;
          setSize: (w: number, h: number, updateStyle?: boolean) => void;
          setRenderTarget: (rt: unknown) => void;
        };
      } | null = null;

      (window as unknown as Record<string, unknown>).XR8 = {
        loadChunk: async () => {},
        XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
        XrController: {
          configure: () => {},
          updateCameraProjectionMatrix: () => {},
          recenter: () => {},
          pipelineModule: () => ({ name: 'reality' }),
        },
        // Trap deprecated FullWindowCanvas: if ever called, flag failure!
        FullWindowCanvas: {
          pipelineModule: () => {
            state.fullWindowCanvasUsed = true;
            return { name: 'fullwindowcanvas' };
          },
        },
        GlTextureRenderer: {
          pipelineModule: () => ({
            name: 'gltexturerenderer',
            onStart: ({ canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number }) => {
              state.glTextureViewport = { width: canvasWidth, height: canvasHeight };
            },
            onCanvasSizeChange: ({ canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number }) => {
              state.glTextureViewport = { width: canvasWidth, height: canvasHeight };
            },
            onRender: () => {},
          }),
        },
        Threejs: {
          xrScene: () => threeScene,
          pipelineModule: () => ({
            name: 'threejsrenderer',
            onStart: ({ canvas, canvasWidth, canvasHeight }: { canvas: HTMLCanvasElement; canvasWidth: number; canvasHeight: number }) => {
              const THREE = (window as unknown as Record<string, Record<string, new (...args: unknown[]) => unknown>>).THREE;
              const scene = new THREE.Scene();
              const camera = new THREE.PerspectiveCamera(60, canvasWidth / canvasHeight, 0.05, 500);
              const renderer = {
                toneMapping: 0,
                toneMappingExposure: 1,
                setSize: (w: number, h: number, updateStyle = true) => {
                  canvas.width = w;
                  canvas.height = h;
                  if (updateStyle) {
                    canvas.style.width = `${w}px`;
                    canvas.style.height = `${h}px`;
                  }
                },
                setRenderTarget: () => {},
              };
              // Mirrors XR8.Threejs calling renderer.setSize(Q, B) with updateStyle=true
              renderer.setSize(canvasWidth, canvasHeight);
              threeScene = { scene, camera, renderer };
            },
            onCanvasSizeChange: ({ canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number }) => {
              threeScene?.renderer.setSize(canvasWidth, canvasHeight);
            },
          }),
        },
        clearCameraPipelineModules: () => {
          modules = [];
        },
        addCameraPipelineModules: (next: PipelineMod[]) => {
          modules.push(...next);
          state.moduleNames = modules.map((m) => m.name);
        },
        run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          activeCanvas = canvas;
          state.runCanvasWidth = canvas.width;
          state.runCanvasHeight = canvas.height;
          lastTrackedW = canvas.width;
          lastTrackedH = canvas.height;

          const fakeGl = {
            SCISSOR_TEST: 0x0c11,
            FRAMEBUFFER: 0x8d40,
            COLOR_BUFFER_BIT: 0x4000,
            isEnabled: () => false,
            disable: () => {},
            enable: () => {},
            bindFramebuffer: () => {},
            colorMask: () => {},
            clearColor: () => {},
            clear: () => {
              state.preClearCount += 1;
            },
          } as unknown as WebGL2RenderingContext;

          modules.forEach((m) =>
            m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
          );
          modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));

          const loop = () => {
            if (!activeCanvas) return;
            if (activeCanvas.width !== lastTrackedW || activeCanvas.height !== lastTrackedH) {
              const cw = activeCanvas.width;
              const ch = activeCanvas.height;
              modules.forEach((m) => m.onCanvasSizeChange?.({ canvasWidth: cw, canvasHeight: ch }));
              if (activeCanvas.width !== cw || activeCanvas.height !== ch) {
                state.mutatedCanvasInsideSizeChange = true;
              }
              lastTrackedW = activeCanvas.width;
              lastTrackedH = activeCanvas.height;
            }
            const reality = { trackingStatus: state.trackingStatus };
            modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality } }));
            modules.forEach((m) => m.onRender?.());
            rafId = window.requestAnimationFrame(loop);
          };
          rafId = window.requestAnimationFrame(loop);
        },
        stop: () => {
          window.cancelAnimationFrame(rafId);
          modules.forEach((m) => m.onDetach?.());
          activeCanvas = null;
          threeScene = null;
        },
      };
    });

    await page.goto('/ar-lab');
    await page.getByTestId('ar-lab-launch-8thwall').click();
    await expect(page.getByTestId('ar-lab-active')).toBeVisible();
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-provider-badge')).toContainText('6DoF SLAM');
    await page.getByTestId('ar-menu-btn').click();
    const setTracking = (status: string) => page.evaluate((trackingStatus) => {
      (window as unknown as { __xr8TestState: { trackingStatus: string } }).__xr8TestState.trackingStatus = trackingStatus;
    }, status);
    await expect(page.getByTestId('ar-tracking-hint')).toContainText('well-lit');
    await expect(page.locator('[data-pin-id]')).toHaveCount(0);
    await setTracking('NORMAL');
    await expect(page.getByTestId('ar-summon-button')).toBeVisible();
    // Check the actual Three.js model, including its idle rotation, while
    // the player sidesteps and turns away. The radar should change, not the pin.
    const readCoin = () => page.evaluate(() => {
      const { scene } = window.XR8!.Threejs.xrScene();
      const coin = scene.getObjectByName('trailhead_coin')!;
      return { position: coin.parent!.position.toArray(), yaw: coin.rotation.y };
    });
    const before = await readCoin();
    await page.evaluate(() => {
      const { camera } = window.XR8!.Threejs.xrScene();
      camera.position.x = 1;
      camera.rotation.y = -Math.PI / 2;
    });
    await expect(page.getByTestId('ar-summon-button')).toBeHidden();
    expect(await readCoin()).toEqual(before);
    await page.evaluate(() => {
      const { camera } = window.XR8!.Threejs.xrScene();
      camera.position.x = 0;
      camera.rotation.y = 0;
    });
    await expect(page.getByTestId('ar-summon-button')).toBeVisible();
    await page.keyboard.down('Space');
    await expect(page.getByText('Pulling In…')).toBeVisible();
    await setTracking('LIMITED');
    await expect(page.getByTestId('ar-tracking-hint')).toBeVisible();
    await expect(page.getByTestId('ar-summon-button')).toBeHidden();
    await page.keyboard.up('Space');
    await setTracking('NORMAL');
    await expect(page.getByTestId('ar-summon-button')).toBeVisible();
    await expect(page.getByTestId('ar-collected-count')).toHaveText('0');
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const xr8 = (window as unknown as Record<string, { preClearCount?: number }>)
              .__xr8TestState;
            return xr8?.preClearCount ?? 0;
          }),
        { timeout: 5000 }
      )
      .toBeGreaterThan(0);

    const initial = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.ar-canvas')!;
      const closeBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Exit AR"]')!;
      const hud = document.getElementById('loota-ar-hud-overlay')!;
      const wrap = canvas.parentElement!;
      return {
        xr8: (window as unknown as Record<string, unknown>).__xr8TestState as {
          moduleNames: string[];
          fullWindowCanvasUsed: boolean;
          preClearCount: number;
          glTextureViewport: { width: number; height: number };
          mutatedCanvasInsideSizeChange: boolean;
          runCanvasWidth: number;
          runCanvasHeight: number;
        },
        parentClass: wrap.className,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        canvasRect: canvas.getBoundingClientRect().toJSON(),
        hudZ: Number(getComputedStyle(hud).zIndex),
        wrapZ: Number(getComputedStyle(wrap).zIndex),
        closeBtnRight: closeBtn.getBoundingClientRect().right,
      };
    });

    // 1. Deprecated FullWindowCanvas must NEVER be used; canvas stays inside .ar-canvas-wrap
    expect(initial.xr8.fullWindowCanvasUsed).toBe(false);
    expect(initial.parentClass).toBe('ar-canvas-wrap');
    expect(initial.hudZ).toBeGreaterThan(initial.wrapZ);

    // 2. Pre-clear module must be registered BEFORE GlTextureRenderer and actually execute
    const preClearIdx = initial.xr8.moduleNames.indexOf('loota-pre-clear');
    const glTexIdx = initial.xr8.moduleNames.indexOf('gltexturerenderer');
    expect(preClearIdx).toBeGreaterThanOrEqual(0);
    expect(glTexIdx).toBeGreaterThan(preClearIdx);
    expect(initial.xr8.preClearCount).toBeGreaterThan(0);

    // 3. Canvas buffer and GlTextureRenderer viewport must match battery-friendly 1.5x DPR (590x1050)
    expect(initial.xr8.runCanvasWidth).toBe(590);
    expect(initial.xr8.runCanvasHeight).toBe(1050);
    expect(initial.canvasWidth).toBe(590);
    expect(initial.canvasHeight).toBe(1050);
    expect(initial.xr8.glTextureViewport).toEqual({ width: 590, height: 1050 });
    expect(Math.round(initial.canvasRect.width)).toBe(393);
    expect(Math.round(initial.canvasRect.height)).toBe(700);

    // 4. Mobile top HUD must not clip past right edge of 393px screen
    expect(initial.closeBtnRight).toBeLessThanOrEqual(393);

    // 5. Dynamic resize (e.g. mobile browser address bar collapse) must keep GlTextureRenderer in sync
    await page.setViewportSize({ width: 393, height: 760 });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('canvas.ar-canvas')!;
            const xr8 = (window as unknown as Record<string, unknown>).__xr8TestState as {
              glTextureViewport: { width: number; height: number };
              mutatedCanvasInsideSizeChange: boolean;
            };
            return {
              glTextureViewport: xr8.glTextureViewport,
              mutatedCanvasInsideSizeChange: xr8.mutatedCanvasInsideSizeChange,
              canvasWidth: canvas.width,
              canvasHeight: canvas.height,
              canvasRectHeight: Math.round(canvas.getBoundingClientRect().height),
            };
          }),
        { timeout: 5000 }
      )
      .toEqual({
        glTextureViewport: { width: 590, height: 1140 },
        mutatedCanvasInsideSizeChange: false,
        canvasWidth: 590,
        canvasHeight: 1140,
        canvasRectHeight: 760,
      });

    // 6. Toggling Battery Saver in AR Tools submenu drops canvas resolution dynamically to 1.0x DPR (393x760)
    await page.getByTestId('ar-menu-btn').click();
    await page.getByTestId('ar-debug-toggle').click();
    await page.getByTestId('ar-power-saver-toggle').click();

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('canvas.ar-canvas')!;
            return { w: canvas.width, h: canvas.height };
          }),
        { timeout: 4000 }
      )
      .toEqual({ w: 393, h: 760 });

    await context.close();
  });

  test('/hunt/[huntId]/play geolocation AR stays stable under continuous noisy GPS while walking & turning, and realigns to map on-screen without refresh', async ({
    browser,
  }) => {
    const mockHuntId = '44444444-4444-4444-8444-444444444444';
    const mockUserId = '55555555-5555-4555-8555-555555555555';
    const baseLat = 35.6721;
    const baseLng = -78.7517;
    // WGS84 offsets around 35.6721°N (~110953 m/deg lat, ~90497 m/deg lng)
    const pinNearLat = baseLat + 12 / 110953; // 12m North
    const pinNearLng = baseLng;
    const pinFarLat = baseLat;
    const pinFarLng = baseLng + 42 / 90497; // 42m East

    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();
    await useMagneticCompass(page, baseLat, baseLng);

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Park Walk Geo Drop',
          type: 'geolocation',
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-geo', name: 'Trailhead Host' },
          participants: [],
          pins: [
            {
              id: 'geo-pin-near',
              order: 0,
              lat: pinNearLat,
              lng: pinNearLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
            {
              id: 'geo-pin-far',
              order: 1,
              lat: pinFarLat,
              lng: pinFarLng,
              objectType: 'giftCard',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-geo-1' },
        });
      }
    );

    // Install controllable 6DoF XR8 camera + continuous mock Geolocation + DeviceOrientation driver
    await page.addInitScript(
      ({ initLat, initLng }) => {
        type PosCb = (pos: GeolocationPosition) => void;
        const watchCallbacks = new Map<number, PosCb>();
        let nextWatchId = 1;

        let currentGps = {
          lat: initLat,
          lng: initLng,
          accuracy: 5,
          timestamp: Date.now(),
        };
        let freshFixOverride: { lat: number; lng: number; accuracy: number } | null = null;
        let freshFixCalls = 0;

        const makeGeoPos = (fix: {
          lat: number;
          lng: number;
          accuracy: number;
          timestamp: number;
        }): GeolocationPosition =>
          ({
            coords: {
              latitude: fix.lat,
              longitude: fix.lng,
              accuracy: fix.accuracy,
              altitude: null,
              altitudeAccuracy: null,
              heading: null,
              speed: null,
              toJSON: () => ({}),
            },
            timestamp: fix.timestamp,
            toJSON: () => ({}),
          }) as GeolocationPosition;

        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            watchPosition: (success: PosCb) => {
              const id = nextWatchId++;
              watchCallbacks.set(id, success);
              // Emit initial fix asynchronously
              window.setTimeout(() => {
                if (watchCallbacks.has(id)) {
                  success(makeGeoPos(currentGps));
                }
              }, 20);
              return id;
            },
            clearWatch: (id: number) => {
              watchCallbacks.delete(id);
            },
            getCurrentPosition: (success: PosCb) => {
              freshFixCalls += 1;
              const fix = freshFixOverride
                ? { ...freshFixOverride, timestamp: Date.now() }
                : { ...currentGps, timestamp: Date.now() };
              currentGps = fix;
              window.setTimeout(() => success(makeGeoPos(fix)), 15);
            },
          },
        });

        // Controllable 6DoF camera state driven by the test
        const camPose = { x: 0, y: 1.6, z: 0, yawRad: 0 };
        const shownPose = { x: 0, z: 0 };

        (window as unknown as Record<string, unknown>).__geoWalkDriver = {
          setCameraPose: (x: number, z: number, yawRad: number) => {
            camPose.x = x;
            camPose.z = z;
            camPose.yawRad = yawRad;
          },
          emitGpsMeters: (eastMeters: number, northMeters: number, accuracy = 6) => {
            currentGps = {
              lat: initLat + northMeters / 110953,
              lng: initLng + eastMeters / 90497,
              accuracy,
              timestamp: Date.now(),
            };
            watchCallbacks.forEach((cb) => cb(makeGeoPos(currentGps)));
          },
          setFreshGpsOverrideMeters: (eastMeters: number, northMeters: number, accuracy = 3.5) => {
            freshFixOverride = {
              lat: initLat + northMeters / 110953,
              lng: initLng + eastMeters / 90497,
              accuracy,
            };
          },
          emitCompassHeading: (headingDeg: number, webkitInvalid = false) => {
            const ev = new Event('deviceorientation') as Event & {
              alpha: number;
              beta: number;
              gamma: number;
              absolute: boolean;
              webkitCompassHeading?: number;
              webkitCompassAccuracy?: number;
            };
            // Simulate upright phone near beta=90° facing headingDeg
            ev.alpha = (720 - headingDeg + (window as unknown as { __declinationDeg: number }).__declinationDeg) % 360;
            ev.beta = 90;
            ev.gamma = 0;
            ev.absolute = true;
            if (webkitInvalid) {
              ev.webkitCompassHeading = (headingDeg + 180) % 360;
              ev.webkitCompassAccuracy = -1; // iOS uncalibrated reading — must be ignored!
            }
            window.dispatchEvent(ev);
          },
          getFreshFixCalls: () => freshFixCalls,
        };

        // Lightweight XR8 runtime stub driving Three.js camera from camPose
        type PipelineMod = {
          name: string;
          onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
          onStart?: (args: {
            canvas: HTMLCanvasElement;
            canvasWidth: number;
            canvasHeight: number;
          }) => void;
          onUpdate?: (frame: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
          onRender?: () => void;
          onDetach?: () => void;
        };

        let modules: PipelineMod[] = [];
        let rafId = 0;
        let threeScene: {
          scene: unknown;
          camera: {
            position: { set: (x: number, y: number, z: number) => void };
            rotation: { order: string; set: (x: number, y: number, z: number) => void };
            updateMatrixWorld: (force?: boolean) => void;
          };
          renderer: {
            toneMapping: number;
            toneMappingExposure: number;
            setSize: (w: number, h: number, updateStyle?: boolean) => void;
            setRenderTarget: (rt: unknown) => void;
          };
        } | null = null;

        (window as unknown as Record<string, unknown>).XR8 = {
          loadChunk: async () => {},
          XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
          XrController: {
            configure: () => {},
            updateCameraProjectionMatrix: () => {},
            recenter: () => {},
            pipelineModule: () => ({ name: 'reality' }),
          },
          GlTextureRenderer: {
            pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
          },
          Threejs: {
            xrScene: () => threeScene,
            pipelineModule: () => ({
              name: 'threejsrenderer',
              onStart: ({
                canvas,
                canvasWidth,
                canvasHeight,
              }: {
                canvas: HTMLCanvasElement;
                canvasWidth: number;
                canvasHeight: number;
              }) => {
                const THREE = (
                  window as unknown as Record<
                    string,
                    Record<string, new (...args: unknown[]) => unknown>
                  >
                ).THREE;
                const scene = new THREE.Scene();
                const camera = new THREE.PerspectiveCamera(
                  60,
                  canvasWidth / canvasHeight,
                  0.05,
                  500
                ) as NonNullable<typeof threeScene>['camera'];
                camera.rotation.order = 'YXZ';
                const renderer = {
                  toneMapping: 0,
                  toneMappingExposure: 1,
                  setSize: (w: number, h: number) => {
                    canvas.width = w;
                    canvas.height = h;
                  },
                  setRenderTarget: () => {},
                };
                renderer.setSize(canvasWidth, canvasHeight);
                threeScene = { scene, camera, renderer };
              },
            }),
          },
          clearCameraPipelineModules: () => {
            modules = [];
          },
          addCameraPipelineModules: (next: PipelineMod[]) => {
            modules.push(...next);
          },
          run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            const fakeGl = {
              SCISSOR_TEST: 0x0c11,
              FRAMEBUFFER: 0x8d40,
              COLOR_BUFFER_BIT: 0x4000,
              isEnabled: () => false,
              disable: () => {},
              enable: () => {},
              bindFramebuffer: () => {},
              colorMask: () => {},
              clearColor: () => {},
              clear: () => {},
            } as unknown as WebGL2RenderingContext;

            modules.forEach((m) =>
              m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
            );
            modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));

            const loop = () => {
              if (threeScene) {
                // Glide: a person cannot cover 3 m in one frame, and the app treats that as a tracking jump
                const shown = shownPose;
                const gap = Math.hypot(camPose.x - shown.x, camPose.z - shown.z);
                const k = gap > 0.45 ? 0.45 / gap : 1;
                shown.x += (camPose.x - shown.x) * k;
                shown.z += (camPose.z - shown.z) * k;
                threeScene.camera.position.set(shown.x, camPose.y, shown.z);
                // Three.js +Y yaw is CCW; clockwise heading yawRad maps to rotation.y = -yawRad
                threeScene.camera.rotation.set(0, -camPose.yawRad, 0);
                threeScene.camera.updateMatrixWorld(true);
              }
              modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } }));
              modules.forEach((m) => m.onRender?.());
              rafId = window.requestAnimationFrame(loop);
            };
            rafId = window.requestAnimationFrame(loop);
          },
          stop: () => {
            window.cancelAnimationFrame(rafId);
            modules.forEach((m) => m.onDetach?.());
            threeScene = null;
          },
        };
      },
      { initLat: baseLat, initLng: baseLng }
    );

    await page.goto(`/hunt/${mockHuntId}/play`);
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();

    await page.getByTestId('ar-join-name').fill('Walker');
    await page.getByTestId('ar-join-phone').fill('5559876543');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-provider-badge')).toContainText('6DoF SLAM');
    await page.getByTestId('ar-menu-btn').click();

    // Seed initial North compass heading and verify iOS invalid compass (-1) is ignored
    await page.evaluate(() => {
      const driver = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)
        .__geoWalkDriver;
      driver.emitCompassHeading(0, false);
      driver.emitCompassHeading(180, true); // invalid accuracy=-1, should be rejected!
    });

    // Wait for GeoAnchorEngine to publish initial anchors via telemetry
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const dbg = (window as unknown as Record<string, { anchors?: unknown[] }>)
              .__LOOTA_AR_DEBUG__;
            return dbg?.anchors?.length ?? 0;
          }),
        { timeout: 5000 }
      )
      .toBe(2);

    // Simulate a person walking North, turning 90° East, turning 180° West, and turning South
    // while GPS updates continuously with ±4m jitter and a 32m multipath spike!
    const walkSteps = [
      { east: 0, north: 2, yawRad: 0, jitterE: 2.8, jitterN: -2.1 },
      { east: 0, north: 5, yawRad: 0, jitterE: -3.2, jitterN: 1.9 },
      { east: 0, north: 8, yawRad: 0.4, jitterE: 3.5, jitterN: -2.5 },
      // 90° turn East + sudden 32m multipath GPS teleport spike (must be rejected!)
      { east: 3, north: 8, yawRad: Math.PI / 2, jitterE: 32, jitterN: -18 },
      { east: 6, north: 8, yawRad: Math.PI / 2, jitterE: -2.9, jitterN: 3.1 },
      // 180° U-turn West
      { east: 3, north: 8, yawRad: -Math.PI / 2, jitterE: 3.4, jitterN: -3.0 },
      { east: 0, north: 8, yawRad: -Math.PI / 2, jitterE: -2.4, jitterN: 2.2 },
      // Turn South back toward origin
      { east: 0, north: 5, yawRad: Math.PI, jitterE: 2.6, jitterN: -2.8 },
    ];

    const observedYaws: number[] = [];
    const observedNearPositions: Array<{ x: number; z: number }> = [];
    const observedFarPositions: Array<{ x: number; z: number }> = [];

    for (const step of walkSteps) {
      await page.evaluate((s) => {
        const driver = (
          window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>
        ).__geoWalkDriver;
        driver.setCameraPose(s.east, -s.north, s.yawRad);
        driver.emitGpsMeters(s.east + s.jitterE, s.north + s.jitterN, 7);
        const deg = (((s.yawRad * 180) / Math.PI) % 360 + 360) % 360;
        driver.emitCompassHeading(deg, false);
      }, step);
      await page.waitForTimeout(180);

      const snap = await page.evaluate(() => {
        const dbg = (
          window as unknown as Record<
            string,
            {
              telemetry: { yawOffsetDeg: number };
              anchors: Array<{ pinId: string; worldPos: { x: number; z: number } }>;
            }
          >
        ).__LOOTA_AR_DEBUG__;
        return {
          yaw: dbg.telemetry.yawOffsetDeg,
          near: dbg.anchors.find((a) => a.pinId === 'geo-pin-near')!.worldPos,
          far: dbg.anchors.find((a) => a.pinId === 'geo-pin-far')!.worldPos,
        };
      });

      observedYaws.push(snap.yaw);
      observedNearPositions.push(snap.near);
      observedFarPositions.push(snap.far);
    }

    // Assert zero 180° swings and rock-solid world anchoring across the entire walk + turns + GPS spikes!
    for (let i = 0; i < observedYaws.length; i++) {
      expect(Math.abs(observedYaws[i])).toBeLessThan(20);
      // Pin Near should stay anchored near (0, -12)
      expect(Math.hypot(observedNearPositions[i].x - 0, observedNearPositions[i].z - -12)).toBeLessThan(2.5);
      // Pin Far should stay anchored near (42, 0)
      expect(Math.hypot(observedFarPositions[i].x - 42, observedFarPositions[i].z - 0)).toBeLessThan(3.0);
    }

    // Now verify ON-SCREEN MAP REALIGNMENT WITHOUT PAGE REFRESH!
    await page.evaluate(() => {
      (window as unknown as Record<string, string>).__noReloadToken = 'still-same-session';
    });

    // Open on-screen Align submenu via unified Menu
    await page.getByTestId('ar-menu-btn').click();
    await page.getByTestId('ar-recenter-btn').click();
    await expect(page.getByTestId('ar-align-panel')).toBeVisible();

    const beforeFlipNear = await page.evaluate(() => {
      const dbg = (
        window as unknown as Record<
          string,
          { anchors: Array<{ pinId: string; worldPos: { x: number; z: number } }> }
        >
      ).__LOOTA_AR_DEBUG__;
      return dbg.anchors.find((a) => a.pinId === 'geo-pin-near')!.worldPos;
    });

    // 1. Tap "Flip 180°" — pin rotates 180° around player's current position (0, -5)
    await page.getByTestId('ar-align-flip-180').click();
    await expect(page.getByTestId('ar-align-deg-readout')).toHaveText(/180°/);
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('Manual');

    const afterFlipNear = await page.evaluate(() => {
      const dbg = (
        window as unknown as Record<
          string,
          { anchors: Array<{ pinId: string; worldPos: { x: number; z: number } }> }
        >
      ).__LOOTA_AR_DEBUG__;
      return dbg.anchors.find((a) => a.pinId === 'geo-pin-near')!.worldPos;
    });
    // Player is at z = -5; flipping pin near z = -12 around z = -5 moves it to z = +2!
    expect(beforeFlipNear.z).toBeLessThan(-9);
    expect(afterFlipNear.z).toBeGreaterThan(-1);

    // 2. Tap "+15°" nudge then "0°" reset
    await page.getByTestId('ar-align-nudge-right-15').click();
    await expect(page.getByTestId('ar-align-deg-readout')).not.toHaveText('0°');
    await page.getByTestId('ar-align-reset-yaw').click();
    await expect(page.getByTestId('ar-align-deg-readout')).toHaveText('0°');

    // 3. Tap "Re-Sync GPS & Map" with a fresh GPS fix (player actually at 2m North, facing North)
    const callsBeforeRealign = await page.evaluate(() => {
      const driver = (
        window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>
      ).__geoWalkDriver;
      driver.setCameraPose(0, -5, 0);
      driver.emitCompassHeading(0, false);
      driver.setFreshGpsOverrideMeters(0, 2, 3.5);
      return driver.getFreshFixCalls() as number;
    });
    await page.waitForTimeout(120);

    await page.getByTestId('ar-realign-snap-btn').click();

    // Wait for fresh getCurrentPosition to apply and re-anchor pin-near (12m N - 2m N = 10m ahead -> z = -15)
    await expect
      .poll(
        async () =>
          page.evaluate((before) => {
            const driver = (
              window as unknown as Record<string, Record<string, () => number>>
            ).__geoWalkDriver;
            const dbg = (
              window as unknown as Record<
                string,
                { anchors: Array<{ pinId: string; worldPos: { x: number; z: number } }> }
              >
            ).__LOOTA_AR_DEBUG__;
            const near = dbg.anchors.find((a) => a.pinId === 'geo-pin-near')!.worldPos;
            return {
              freshCallsDelta: driver.getFreshFixCalls() - before,
              nearZ: Math.round(near.z),
              token: (window as unknown as Record<string, string>).__noReloadToken,
            };
          }, callsBeforeRealign),
        { timeout: 5000 }
      )
      .toEqual({
        freshCallsDelta: 1,
        nearZ: -15,
        token: 'still-same-session',
      });

    await context.close();
  });

  test('/hunt/[huntId]/play detects frozen camera after screen lock/unlock and reloads camera front-and-center without refreshing the page', async ({
    browser,
  }) => {
    const mockHuntId = '66666666-6666-4666-8666-666666666666';
    const mockUserId = '77777777-7777-4777-8777-777777777777';

    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Screen Lock Recovery Drop',
          type: 'proximity',
          proximityRadiusFt: 50,
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-rec', name: 'Trailhead Host' },
          participants: [],
          pins: [
            {
              id: 'rec-pin-1',
              order: 0,
              distanceFt: 18,
              directionStr: 'N',
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-rec-1' },
        });
      }
    );

    await page.addInitScript(() => {
      // Controllable document.visibilityState for simulating phone screen off -> on
      let mockVisibility: DocumentVisibilityState = 'visible';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => mockVisibility,
      });

      type PipelineMod = {
        name: string;
        onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
        onStart?: (args: {
          canvas: HTMLCanvasElement;
          canvasWidth: number;
          canvasHeight: number;
        }) => void;
        onCameraStatusChange?: (args: {
          status: string;
          stream?: MediaStream;
          video?: HTMLVideoElement;
        }) => void;
        onUpdate?: (frame: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
        onRender?: () => void;
        onDetach?: () => void;
      };

      const cameraLifecycle = {
        runCount: 0,
        stopCount: 0,
        loopFrozen: false,
        activeTrack: null as (EventTarget & { readyState: string; muted: boolean }) | null,
      };

      let modules: PipelineMod[] = [];
      let rafId = 0;
      let threeScene: {
        scene: unknown;
        camera: unknown;
        renderer: {
          toneMapping: number;
          toneMappingExposure: number;
          setSize: (w: number, h: number) => void;
          setRenderTarget: (rt: unknown) => void;
        };
      } | null = null;

      (window as unknown as Record<string, unknown>).__cameraRecoveryDriver = {
        getStats: () => ({
          runCount: cameraLifecycle.runCount,
          stopCount: cameraLifecycle.stopCount,
        }),
        simulateScreenOffWithEndedTrack: () => {
          mockVisibility = 'hidden';
          document.dispatchEvent(new Event('visibilitychange'));
          if (cameraLifecycle.activeTrack) {
            cameraLifecycle.activeTrack.readyState = 'ended';
            cameraLifecycle.activeTrack.dispatchEvent(new Event('ended'));
          }
        },
        simulateScreenOn: () => {
          mockVisibility = 'visible';
          document.dispatchEvent(new Event('visibilitychange'));
        },
        simulateScreenOffWithFrozenLoop: () => {
          mockVisibility = 'hidden';
          document.dispatchEvent(new Event('visibilitychange'));
          cameraLifecycle.loopFrozen = true;
        },
      };

      (window as unknown as Record<string, unknown>).XR8 = {
        loadChunk: async () => {},
        XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
        XrController: {
          configure: () => {},
          updateCameraProjectionMatrix: () => {},
          recenter: () => {},
          pipelineModule: () => ({ name: 'reality' }),
        },
        GlTextureRenderer: {
          pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
        },
        Threejs: {
          xrScene: () => threeScene,
          pipelineModule: () => ({
            name: 'threejsrenderer',
            onStart: ({
              canvas,
              canvasWidth,
              canvasHeight,
            }: {
              canvas: HTMLCanvasElement;
              canvasWidth: number;
              canvasHeight: number;
            }) => {
              const THREE = (
                window as unknown as Record<
                  string,
                  Record<string, new (...args: unknown[]) => unknown>
                >
              ).THREE;
              const scene = new THREE.Scene();
              const camera = new THREE.PerspectiveCamera(60, canvasWidth / canvasHeight, 0.05, 500);
              const renderer = {
                toneMapping: 0,
                toneMappingExposure: 1,
                setSize: (w: number, h: number) => {
                  canvas.width = w;
                  canvas.height = h;
                },
                setRenderTarget: () => {},
              };
              renderer.setSize(canvasWidth, canvasHeight);
              threeScene = { scene, camera, renderer };
            },
          }),
        },
        clearCameraPipelineModules: () => {
          modules = [];
        },
        addCameraPipelineModules: (next: PipelineMod[]) => {
          modules.push(...next);
        },
        run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          cameraLifecycle.runCount += 1;
          cameraLifecycle.loopFrozen = false;

          const mockTrack = Object.assign(new EventTarget(), {
            readyState: 'live',
            muted: false,
            stop: () => {
              mockTrack.readyState = 'ended';
            },
          });
          cameraLifecycle.activeTrack = mockTrack;
          const mockStream = {
            getVideoTracks: () => [mockTrack],
          } as unknown as MediaStream;

          const fakeGl = {
            SCISSOR_TEST: 0x0c11,
            FRAMEBUFFER: 0x8d40,
            COLOR_BUFFER_BIT: 0x4000,
            isEnabled: () => false,
            disable: () => {},
            enable: () => {},
            bindFramebuffer: () => {},
            colorMask: () => {},
            clearColor: () => {},
            clear: () => {},
          } as unknown as WebGL2RenderingContext;

          modules.forEach((m) =>
            m.onCameraStatusChange?.({ status: 'hasStream', stream: mockStream })
          );
          modules.forEach((m) =>
            m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
          );
          modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));

          const loop = () => {
            if (!cameraLifecycle.loopFrozen) {
              modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } }));
              modules.forEach((m) => m.onRender?.());
            }
            rafId = window.requestAnimationFrame(loop);
          };
          rafId = window.requestAnimationFrame(loop);
        },
        stop: () => {
          cameraLifecycle.stopCount += 1;
          window.cancelAnimationFrame(rafId);
          modules.forEach((m) => m.onDetach?.());
          threeScene = null;
        },
      };
    });

    await page.goto(`/hunt/${mockHuntId}/play`);
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();
    await page.getByTestId('ar-join-name').fill('Sleeper');
    await page.getByTestId('ar-join-phone').fill('5552223333');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-provider-badge')).toContainText('6DoF SLAM');
    await page.getByTestId('ar-menu-btn').click();

    // Save session token and initial canvas reference to prove zero page reload + fresh WebGL canvas
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__noReloadToken = 'camera-recovery-session';
      w.__initialCanvas = document.querySelector('canvas.ar-canvas');
    });

    // Scenario 1: Screen turns off -> OS kills camera stream track -> Screen turns back on
    await page.evaluate(() => {
      const driver = (
        window as unknown as Record<string, Record<string, () => void>>
      ).__cameraRecoveryDriver;
      driver.simulateScreenOffWithEndedTrack();
      driver.simulateScreenOn();
    });

    // Front-and-center "Camera Feed Paused" prompt appears automatically
    await expect(page.getByTestId('ar-camera-frozen-banner')).toBeVisible({ timeout: 3000 });
    await page.getByTestId('ar-reload-camera-btn').click();

    // Banner clears, XR8 stopped & restarted cleanly on a fresh <canvas>, zero page reload
    await expect(page.getByTestId('ar-camera-frozen-banner')).toBeHidden({ timeout: 4000 });
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const w = window as unknown as Record<string, unknown>;
            const driver = w.__cameraRecoveryDriver as {
              getStats: () => { runCount: number; stopCount: number };
            };
            const currentCanvas = document.querySelector('canvas.ar-canvas');
            return {
              ...driver.getStats(),
              canvasReplaced: currentCanvas !== null && currentCanvas !== w.__initialCanvas,
              token: w.__noReloadToken,
            };
          }),
        { timeout: 5000 }
      )
      .toEqual({
        runCount: 2,
        stopCount: 1,
        canvasReplaced: true,
        token: 'camera-recovery-session',
      });

    // Scenario 2: Screen turns off -> render loop freezes completely -> Screen turns back on
    await page.evaluate(() => {
      const driver = (
        window as unknown as Record<string, Record<string, () => void>>
      ).__cameraRecoveryDriver;
      driver.simulateScreenOffWithFrozenLoop();
      driver.simulateScreenOn();
    });

    // Resume watchdog detects stalled frames within ~1.2s and shows front-and-center reload prompt
    await expect(page.getByTestId('ar-camera-frozen-banner')).toBeVisible({ timeout: 4000 });
    await page.getByTestId('ar-reload-camera-btn').click();
    await expect(page.getByTestId('ar-camera-frozen-banner')).toBeHidden({ timeout: 4000 });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const driver = (
              window as unknown as Record<
                string,
                { getStats: () => { runCount: number; stopCount: number } }
              >
            ).__cameraRecoveryDriver;
            return driver.getStats();
          }),
        { timeout: 5000 }
      )
      .toEqual({ runCount: 3, stopCount: 2 });

    await context.close();
  });

  test('/hunt/[huntId]/play falls back to motion sensors when the camera never tracks, and keeps the screen on', async ({
    browser,
  }) => {
    const huntId = '88888888-8888-4888-8888-888888888888';
    const userId = '99999999-9999-4999-8999-999999999999';
    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.route(/\/api\/users(\/|\?|$)/, (route) =>
      route.fulfill({ status: 201, json: { message: 'Registered', userId } })
    );
    await page.route(new RegExp(`/api/client/hunts/${huntId}/participants`), (route) =>
      route.fulfill({ status: 201, json: { message: 'Joined', participationId: 'p' } })
    );
    await page.route(new RegExp(`/api/client/hunts/${huntId}(\\?|$)`), (route) =>
      route.fulfill({
        json: {
          id: huntId,
          name: 'Dark Room Drop',
          type: 'proximity',
          proximityRadiusFt: 50,
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host', name: 'Host' },
          participants: [],
          pins: [{ id: 'dark-1', order: 0, distanceFt: 18, directionStr: 'N', objectType: 'coin', collectedByUserId: null }],
        },
      })
    );
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      w.__lootaSkipHowTo = true;
      w.__wakeLocks = 0;
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: { request: async () => ((w.__wakeLocks += 1), { release: async () => {} }) },
      });
      let modules: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      let raf = 0;
      let three: unknown = null;
      const noop = () => {};
      const gl = new Proxy({}, { get: () => noop });
      const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false, stop: noop });
      w.XR8 = {
        loadChunk: async () => {},
        XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
        XrController: {
          configure: noop,
          updateCameraProjectionMatrix: noop,
          recenter: noop,
          pipelineModule: () => ({ name: 'reality' }),
        },
        GlTextureRenderer: { pipelineModule: () => ({ name: 'gltexturerenderer', onRender: noop }) },
        Threejs: {
          xrScene: () => three,
          pipelineModule: () => ({
            name: 'threejsrenderer',
            onStart: () => {
              three = {
                scene: new w.THREE.Scene(),
                camera: new w.THREE.PerspectiveCamera(60, 0.5, 0.05, 500),
                renderer: { toneMapping: 0, toneMappingExposure: 1, setSize: noop, setRenderTarget: noop },
              };
            },
          }),
        },
        clearCameraPipelineModules: () => (modules = []),
        addCameraPipelineModules: (next: unknown[]) => modules.push(...next),
        run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          modules.forEach((m) => m.onCameraStatusChange?.({ status: 'hasStream', stream: { getVideoTracks: () => [track] } }));
          modules.forEach((m) => m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height }));
          modules.forEach((m) => m.onAttach?.({ GLctx: gl }));
          const loop = () => {
            modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'LIMITED' } } }));
            modules.forEach((m) => m.onRender?.());
            raf = requestAnimationFrame(loop);
          };
          raf = requestAnimationFrame(loop);
        },
        stop: () => {
          cancelAnimationFrame(raf);
          modules.forEach((m) => m.onDetach?.());
        },
      };
    });

    await page.goto(`/hunt/${huntId}/play`);
    await page.getByTestId('ar-join-name').fill('Night Owl');
    await page.getByTestId('ar-join-phone').fill('5552223333');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __wakeLocks: number }).__wakeLocks)).toBeGreaterThan(0);
    await expect(page.getByTestId('ar-lowlight-gyro-btn')).toBeVisible({ timeout: 12000 });

    await expect(page.getByText(/motion sensors are placing the loot/)).toBeVisible({ timeout: 25000 });
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-provider-badge')).toContainText('Gyro');
    await context.close();
  });

  test('/hunt/[huntId]/play requests geolocation synchronously inside iOS Safari user gesture, falls back to indoor Wi-Fi location on high-accuracy timeout, and recovers from blocked GPS via HUD button', async ({
    browser,
  }) => {
    const mockHuntId = 'e19fcaed-2287-4ff9-b8ab-e2b6a6f06b3a';
    const mockUserId = '88888888-8888-4888-8888-888888888888';

    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Home Test',
          type: 'geolocation',
          proximityRadiusFt: null,
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-home', name: 'Host' },
          participants: [],
          pins: [
            {
              id: '5a81d1aa-8de8-417a-bd62-427b1290e583',
              order: 0,
              lat: 35.67205732053008,
              lng: -78.7517986815747,
              objectType: 'coin',
              collectedByUserId: null,
            },
            {
              id: 'd3a394f3-b93c-4bdb-8f2e-c0b9f99b3392',
              order: 1,
              lat: 35.67207093890904,
              lng: -78.75178325887286,
              objectType: 'coin',
              collectedByUserId: null,
            },
            {
              id: 'c124e515-a6ed-4a9e-aff2-3e1160b50715',
              order: 2,
              lat: 35.67206004420605,
              lng: -78.75175844843947,
              objectType: 'giftCard',
              collectedByUserId: null,
            },
            {
              id: '7ed3da2c-325b-401d-9879-96db13710615',
              order: 3,
              lat: 35.67205132844256,
              lng: -78.75174704905116,
              objectType: 'giftCard',
              collectedByUserId: null,
            },
            {
              id: 'c2aab069-2369-4598-821f-5353c2b76bf2',
              order: 4,
              lat: 35.6721390307691,
              lng: -78.75173564966285,
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-home-1' },
        });
      }
    );

    // Faithful iOS Safari permission model:
    //  1. Geolocation called BEFORE any user click is blocked (code 1).
    //  2. Calling DeviceOrientationEvent.requestPermission() consumes transient user gesture
    //     on its async resolution — so if Geolocation is called AFTER awaiting orientation
    //     permission, iOS Safari blocks Geolocation!
    //  3. Indoors: enableHighAccuracy:true times out (code 3), while enableHighAccuracy:false
    //     succeeds with a Wi-Fi/cell fix!
    await page.addInitScript(() => {
      let inSyncUserTap = false;
      let blockGpsTemporarily = true; // Start blocked on initial tap to test HUD recovery button too!
      const callLog: Array<{ api: string; inSyncUserTap: boolean; highAccuracy?: boolean }> = [];

      window.addEventListener(
        'click',
        () => {
          inSyncUserTap = true;
          // Transient user activation lasts for the current click event dispatch turn
          // (and expires before any async network/timer callback resolves)
          window.setTimeout(() => {
            inSyncUserTap = false;
          }, 0);
        },
        true
      );

      // Simulate iOS 13+ DeviceOrientationEvent & DeviceMotionEvent async permission dialogs
      const doe = window.DeviceOrientationEvent as unknown as Record<string, unknown>;
      if (doe) {
        doe.requestPermission = () => {
          callLog.push({ api: 'DeviceOrientation.requestPermission', inSyncUserTap });
          return new Promise<'granted' | 'denied'>((resolve) => {
            window.setTimeout(() => resolve(inSyncUserTap ? 'granted' : 'denied'), 25);
          });
        };
      }
      const dme = window.DeviceMotionEvent as unknown as Record<string, unknown>;
      if (dme) {
        dme.requestPermission = () => {
          callLog.push({ api: 'DeviceMotion.requestPermission', inSyncUserTap });
          return new Promise<'granted' | 'denied'>((resolve) => {
            window.setTimeout(() => resolve('granted'), 25);
          });
        };
      }

      const makeGeoError = (code: number, message: string): GeolocationPositionError =>
        ({
          code,
          message,
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        }) as GeolocationPositionError;

      const makeIndoorWifiPos = (): GeolocationPosition =>
        ({
          coords: {
            latitude: 35.672,
            longitude: -78.7518,
            accuracy: 28,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        }) as GeolocationPosition;

      let gpsGrantedOnce = false;
      let nextWatchId = 1;

      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          watchPosition: (
            _success: PositionCallback,
            error?: PositionErrorCallback,
            options?: PositionOptions
          ) => {
            const id = nextWatchId++;
            const allowed = (inSyncUserTap || gpsGrantedOnce) && !blockGpsTemporarily;
            callLog.push({
              api: 'geolocation.watchPosition',
              inSyncUserTap,
              highAccuracy: Boolean(options?.enableHighAccuracy),
            });
            if (!allowed) {
              window.setTimeout(() => error?.(makeGeoError(1, 'User denied Geolocation')), 15);
              return id;
            }
            gpsGrantedOnce = true;
            // Indoors: high-accuracy satellite lock times out!
            window.setTimeout(() => error?.(makeGeoError(3, 'Indoor GPS timeout')), 30);
            return id;
          },
          clearWatch: () => {},
          getCurrentPosition: (
            success: PositionCallback,
            error?: PositionErrorCallback,
            options?: PositionOptions
          ) => {
            const highAcc = Boolean(options?.enableHighAccuracy);
            const allowed = (inSyncUserTap || gpsGrantedOnce) && !blockGpsTemporarily;
            callLog.push({
              api: 'geolocation.getCurrentPosition',
              inSyncUserTap,
              highAccuracy: highAcc,
            });
            if (!allowed) {
              window.setTimeout(() => error?.(makeGeoError(1, 'User denied Geolocation')), 15);
              return;
            }
            gpsGrantedOnce = true;
            if (highAcc) {
              // Indoors: high-accuracy satellite lock times out -> SensorHub must fall back to coarse Wi-Fi!
              window.setTimeout(() => error?.(makeGeoError(3, 'Indoor GPS timeout')), 25);
            } else {
              window.setTimeout(() => success(makeIndoorWifiPos()), 20);
            }
          },
        },
      });

      (window as unknown as Record<string, unknown>).__iosGeoTest = {
        getCallLog: () => callLog,
        allowUserToGrantGpsOnNextTap: () => {
          blockGpsTemporarily = false;
        },
      };

      // Minimal XR8 stub
      type PipelineMod = {
        name: string;
        onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
        onStart?: (args: {
          canvas: HTMLCanvasElement;
          canvasWidth: number;
          canvasHeight: number;
        }) => void;
        onUpdate?: (frame: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
        onRender?: () => void;
        onDetach?: () => void;
      };
      let modules: PipelineMod[] = [];
      let rafId = 0;
      let threeScene: {
        scene: unknown;
        camera: unknown;
        renderer: {
          toneMapping: number;
          toneMappingExposure: number;
          setSize: (w: number, h: number) => void;
          setRenderTarget: (rt: unknown) => void;
        };
      } | null = null;

      (window as unknown as Record<string, unknown>).XR8 = {
        loadChunk: async () => {},
        XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
        XrController: {
          configure: () => {},
          updateCameraProjectionMatrix: () => {},
          recenter: () => {},
          pipelineModule: () => ({ name: 'reality' }),
        },
        GlTextureRenderer: {
          pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
        },
        Threejs: {
          xrScene: () => threeScene,
          pipelineModule: () => ({
            name: 'threejsrenderer',
            onStart: ({
              canvas,
              canvasWidth,
              canvasHeight,
            }: {
              canvas: HTMLCanvasElement;
              canvasWidth: number;
              canvasHeight: number;
            }) => {
              const THREE = (
                window as unknown as Record<
                  string,
                  Record<string, new (...args: unknown[]) => unknown>
                >
              ).THREE;
              const scene = new THREE.Scene();
              const camera = new THREE.PerspectiveCamera(60, canvasWidth / canvasHeight, 0.05, 500);
              const renderer = {
                toneMapping: 0,
                toneMappingExposure: 1,
                setSize: (w: number, h: number) => {
                  canvas.width = w;
                  canvas.height = h;
                },
                setRenderTarget: () => {},
              };
              renderer.setSize(canvasWidth, canvasHeight);
              threeScene = { scene, camera, renderer };
            },
          }),
        },
        clearCameraPipelineModules: () => {
          modules = [];
        },
        addCameraPipelineModules: (next: PipelineMod[]) => {
          modules.push(...next);
        },
        run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
          const fakeGl = {
            SCISSOR_TEST: 0x0c11,
            FRAMEBUFFER: 0x8d40,
            COLOR_BUFFER_BIT: 0x4000,
            isEnabled: () => false,
            disable: () => {},
            enable: () => {},
            bindFramebuffer: () => {},
            colorMask: () => {},
            clearColor: () => {},
            clear: () => {},
          } as unknown as WebGL2RenderingContext;
          modules.forEach((m) =>
            m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
          );
          modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));
          const loop = () => {
            modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } }));
            modules.forEach((m) => m.onRender?.());
            rafId = window.requestAnimationFrame(loop);
          };
          rafId = window.requestAnimationFrame(loop);
        },
        stop: () => {
          window.cancelAnimationFrame(rafId);
          modules.forEach((m) => m.onDetach?.());
          threeScene = null;
        },
      };
    });

    await page.goto(`/hunt/${mockHuntId}/play`);
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();

    // 1. Verify NO non-gesture geolocation calls fired during page load before user tapped Join!
    const preTapCalls = await page.evaluate(() => {
      const h = (window as unknown as Record<string, { getCallLog: () => unknown[] }>)
        .__iosGeoTest;
      return h.getCallLog();
    });
    expect(preTapCalls).toEqual([]);

    // 2. Tap Join while GPS is initially blocked -> verify ALL permission calls ran synchronously inside the user gesture!
    await page.getByTestId('ar-join-name').fill('IndoorTester');
    await page.getByTestId('ar-join-phone').fill('5554447777');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    const postJoinCalls = await page.evaluate(() => {
      const h = (
        window as unknown as Record<
          string,
          { getCallLog: () => Array<{ api: string; inSyncUserTap: boolean }> }
        >
      ).__iosGeoTest;
      return h.getCallLog();
    });
    expect(
      postJoinCalls
        .slice(0, 4)
        .every((c) => c.inSyncUserTap === true)
    ).toBe(true);

    // 3. Instead of hanging silently on "Scanning for loot…", HUD surfaces "Tap to Enable Location"!
    const enableBtn = page.getByTestId('ar-enable-gps-btn');
    await expect(enableBtn).toBeVisible({ timeout: 4000 });
    await expect(enableBtn).toContainText('Tap to Enable Location');
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('Location is off');

    // 4. User enables Location and taps the on-screen "Tap to Enable Location" pill (indoors: high-accuracy times out -> coarse Wi-Fi succeeds!)
    await page.evaluate(() => {
      const h = (
        window as unknown as Record<string, { allowUserToGrantGpsOnNextTap: () => void }>
      ).__iosGeoTest;
      h.allowUserToGrantGpsOnNextTap();
    });
    await enableBtn.click();

    // 5. All 5 Home Test pins spawn, GPS ±28m appears in the Menu, and nearby Gold Coin locks into Hold to Summon!
    await expect(page.getByTestId('ar-summon-button')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('ar-focus-badge')).toContainText('Gold Coin');
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('GPS ±28m', {
      timeout: 5000,
    });
    await page.getByTestId('ar-menu-btn').click();
    const anchorCount = await page.evaluate(() => {
      const dbg = (window as unknown as Record<string, { anchors?: unknown[] }>)
        .__LOOTA_AR_DEBUG__;
      return dbg?.anchors?.length ?? 0;
    });
    expect(anchorCount).toBe(5);

    await context.close();
  });

  test('/hunt/[huntId]/play rejects uncalibrated relative alpha, locks True North continuously when facing West, and renders distant loot labels at readable >=24% screen width', async ({
    browser,
  }) => {
    const mockHuntId = '99999999-9999-4999-8999-999999999999';
    const mockUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const baseLat = 35.6721;
    const baseLng = -78.7517;
    // Place distant pin 65 meters (~213 ft) straight West of player!
    const pinWestLat = baseLat;
    const pinWestLng = baseLng - 65 / 90497;

    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();
    await useMagneticCompass(page, baseLat, baseLng);

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'True North & Far Label Drop',
          type: 'geolocation',
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-tn', name: 'Host' },
          participants: [],
          pins: [
            {
              id: 'far-west-pin',
              order: 0,
              lat: pinWestLat,
              lng: pinWestLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-tn-1' },
        });
      }
    );

    await page.addInitScript(
      ({ initLat, initLng }) => {
        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            watchPosition: (success: PositionCallback) => {
              window.setTimeout(() => {
                success({
                  coords: {
                    latitude: initLat,
                    longitude: initLng,
                    accuracy: 5,
                    altitude: null,
                    altitudeAccuracy: null,
                    heading: null,
                    speed: null,
                    toJSON: () => ({}),
                  },
                  timestamp: Date.now(),
                  toJSON: () => ({}),
                } as GeolocationPosition);
              }, 15);
              return 1;
            },
            clearWatch: () => {},
            getCurrentPosition: (success: PositionCallback) => {
              window.setTimeout(() => {
                success({
                  coords: {
                    latitude: initLat,
                    longitude: initLng,
                    accuracy: 5,
                    altitude: null,
                    altitudeAccuracy: null,
                    heading: null,
                    speed: null,
                    toJSON: () => ({}),
                  },
                  timestamp: Date.now(),
                  toJSON: () => ({}),
                } as GeolocationPosition);
              }, 15);
            },
          },
        });

        let threeScene: {
          scene: { children: Array<{ children?: Array<{ name?: string; scale?: { x: number; y: number }; visible?: boolean }> }> };
          camera: {
            fov: number;
            aspect: number;
            position: { set: (x: number, y: number, z: number) => void };
            rotation: { order: string; set: (x: number, y: number, z: number) => void };
            updateMatrixWorld: (force?: boolean) => void;
          };
          renderer: {
            toneMapping: number;
            toneMappingExposure: number;
            setSize: (w: number, h: number) => void;
            setRenderTarget: (rt: unknown) => void;
          };
        } | null = null;

        (window as unknown as Record<string, unknown>).__trueNorthDriver = {
          // Emit a bogus relative deviceorientation (alpha=0, absolute=false) that previously
          // tricked the app into thinking West (where the user started) was 0° North!
          emitRelativeZeroEvent: () => {
            const ev = new Event('deviceorientation') as Event & {
              alpha: number;
              beta: number;
              gamma: number;
              absolute: boolean;
            };
            ev.alpha = 0;
            ev.beta = 85;
            ev.gamma = 0;
            ev.absolute = false;
            window.dispatchEvent(ev);
          },
          // Emit real True-North compass saying phone is facing West (270°)
          emitTrueWestCompass: () => {
            const ev = new Event('deviceorientationabsolute') as Event & {
              alpha: number;
              beta: number;
              gamma: number;
              absolute: boolean;
            };
            // W3C alpha = 90° -> 360 - 90 = 270° (West)
            ev.alpha = 90 + (window as unknown as { __declinationDeg: number }).__declinationDeg;
            ev.beta = 85;
            ev.gamma = 0;
            ev.absolute = true;
            window.dispatchEvent(ev);
          },
          getFarLabelScreenFraction: () => {
            if (!threeScene) return 0;
            const cam = threeScene.camera;
            for (const obj of threeScene.scene.children) {
              if (!obj.children) continue;
              // Find the Sprite child (renderOrder 20) inside the loot bundle
              const sprite = obj.children.find(
                (c) =>
                  (c as unknown as { isSprite?: boolean; visible?: boolean }).isSprite &&
                  c.visible
              );
              if (sprite && sprite.scale) {
                const dist = 65;
                const vFovRad = (cam.fov * Math.PI) / 180;
                const visW = 2 * dist * Math.tan(vFovRad * 0.5) * cam.aspect;
                return sprite.scale.x / visW;
              }
            }
            return 0;
          },
        };

        type PipelineMod = {
          name: string;
          onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
          onStart?: (args: {
            canvas: HTMLCanvasElement;
            canvasWidth: number;
            canvasHeight: number;
          }) => void;
          onUpdate?: (frame: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
          onRender?: () => void;
          onDetach?: () => void;
        };
        let modules: PipelineMod[] = [];
        let rafId = 0;

        (window as unknown as Record<string, unknown>).XR8 = {
          loadChunk: async () => {},
          XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
          XrController: {
            configure: () => {},
            updateCameraProjectionMatrix: () => {},
            recenter: () => {},
            pipelineModule: () => ({ name: 'reality' }),
          },
          GlTextureRenderer: {
            pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
          },
          Threejs: {
            xrScene: () => threeScene,
            pipelineModule: () => ({
              name: 'threejsrenderer',
              onStart: ({
                canvas,
                canvasWidth,
                canvasHeight,
              }: {
                canvas: HTMLCanvasElement;
                canvasWidth: number;
                canvasHeight: number;
              }) => {
                const THREE = (
                  window as unknown as Record<
                    string,
                    Record<string, new (...args: unknown[]) => unknown>
                  >
                ).THREE;
                const scene = new THREE.Scene() as NonNullable<typeof threeScene>['scene'];
                const camera = new THREE.PerspectiveCamera(
                  60,
                  canvasWidth / canvasHeight,
                  0.05,
                  500
                ) as NonNullable<typeof threeScene>['camera'];
                camera.rotation.order = 'YXZ';
                const renderer = {
                  toneMapping: 0,
                  toneMappingExposure: 1,
                  setSize: (w: number, h: number) => {
                    canvas.width = w;
                    canvas.height = h;
                  },
                  setRenderTarget: () => {},
                };
                renderer.setSize(canvasWidth, canvasHeight);
                threeScene = { scene, camera, renderer };
              },
            }),
          },
          clearCameraPipelineModules: () => {
            modules = [];
          },
          addCameraPipelineModules: (next: PipelineMod[]) => {
            modules.push(...next);
          },
          run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            const fakeGl = {
              SCISSOR_TEST: 0x0c11,
              FRAMEBUFFER: 0x8d40,
              COLOR_BUFFER_BIT: 0x4000,
              isEnabled: () => false,
              disable: () => {},
              enable: () => {},
              bindFramebuffer: () => {},
              colorMask: () => {},
              clearColor: () => {},
              clear: () => {},
            } as unknown as WebGL2RenderingContext;
            modules.forEach((m) =>
              m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
            );
            modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));
            const loop = () => {
              if (threeScene) {
                // Camera looks straight down SLAM -Z (where the user started physically facing West!)
                threeScene.camera.position.set(0, 1.6, 0);
                threeScene.camera.rotation.set(0, 0, 0);
                threeScene.camera.updateMatrixWorld(true);
              }
              modules.forEach((m) => m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } }));
              modules.forEach((m) => m.onRender?.());
              rafId = window.requestAnimationFrame(loop);
            };
            rafId = window.requestAnimationFrame(loop);
          },
          stop: () => {
            window.cancelAnimationFrame(rafId);
            modules.forEach((m) => m.onDetach?.());
            threeScene = null;
          },
        };
      },
      { initLat: baseLat, initLng: baseLng }
    );

    await page.goto(`/hunt/${mockHuntId}/play`);
    await page.getByTestId('ar-join-name').fill('WestWalker');
    await page.getByTestId('ar-join-phone').fill('5558889999');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    // 1. Flood bogus relative alpha=0 events (must be completely ignored as non-True-North!)
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { emitRelativeZeroEvent: () => void }>)
        .__trueNorthDriver;
      for (let i = 0; i < 5; i++) d.emitRelativeZeroEvent();
    });

    // 2. Now emit real True-North compass saying the camera (SLAM -Z) is facing West (270°)!
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { emitTrueWestCompass: () => void }>)
        .__trueNorthDriver;
      d.emitTrueWestCompass();
    });

    // Because the user is facing West (SLAM -Z = West) and the pin is 65m West, the pin MUST
    // lock directly in front of the camera (worldPos.x ~ 0, worldPos.z ~ -65) and its distant
    // distance pill must be visible and occupy ~28% of the mobile viewport width (>= 100 CSS px)!
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const dbg = (
              window as unknown as Record<
                string,
                {
                  telemetry?: { yawOffsetDeg: number };
                  anchors?: Array<{ pinId: string; worldPos: { x: number; z: number } }>;
                }
              >
            ).__LOOTA_AR_DEBUG__;
            const d = (
              window as unknown as Record<string, { getFarLabelScreenFraction: () => number }>
            ).__trueNorthDriver;
            const pin = dbg?.anchors?.[0];
            if (!pin || !dbg?.telemetry) return null;
            return {
              yawDeg: Math.round(dbg.telemetry.yawOffsetDeg) || 0,
              pinX: Math.round(pin.worldPos.x) || 0,
              pinZ: Math.round(pin.worldPos.z) || 0,
              labelScreenWidthPct: Math.round(d.getFarLabelScreenFraction() * 100),
            };
          }),
        { timeout: 4000 }
      )
      .toEqual({
        yawDeg: -90,
        pinX: 0,
        pinZ: -65,
        labelScreenWidthPct: 28,
      });

    await context.close();
  });

  test('/hunt/[huntId]/play shows quarter-mile+ loot along virtual horizon as generic sparkles, expands glow + discernible mini 3D model + focus info on center scan, and adapts to phone elevation', async ({
    browser,
  }) => {
    const mockHuntId = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
    const mockUserId = 'eeeeeeee-1111-4222-8333-ffffffffffff';
    const baseLat = 37.7749;
    const baseLng = -122.4194;
    const metersPerDegLat = 110992;
    const metersPerDegLng = 88000;

    // 1) Gift Card at 480m (~0.30 mi) due North (0°)
    // 2) Clustered Gold Coin right behind/beside it at 510m (~0.32 mi) N3°E (+26m E, +509m N)
    // 3) Off-center Gold Coin at 540m (~0.34 mi) N21°E (+193m E, +504m N — visible in periphery when facing North!)
    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();
    await useMagneticCompass(page, baseLat, baseLng);

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Quarter Mile Horizon Scout',
          type: 'geolocation',
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-hz', name: 'Trailhead Host' },
          participants: [],
          pins: [
            {
              id: 'hz-north-epic',
              order: 0,
              lat: baseLat + 480 / metersPerDegLat,
              lng: baseLng,
              objectType: 'giftCard',
              collectedByUserId: null,
            },
            {
              id: 'hz-north-cluster-coin',
              order: 1,
              lat: baseLat + 509 / metersPerDegLat,
              lng: baseLng + 26 / metersPerDegLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
            {
              id: 'hz-periphery-coin',
              order: 2,
              lat: baseLat + 504 / metersPerDegLat,
              lng: baseLng + 193 / metersPerDegLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-hz-1' },
        });
      }
    );

    await page.addInitScript(
      ({ initLat, initLng }) => {
        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            watchPosition: (success: PositionCallback) => {
              window.setTimeout(() => {
                success({
                  coords: {
                    latitude: initLat,
                    longitude: initLng,
                    accuracy: 4,
                    altitude: null,
                    altitudeAccuracy: null,
                    heading: null,
                    speed: null,
                    toJSON: () => ({}),
                  },
                  timestamp: Date.now(),
                  toJSON: () => ({}),
                } as GeolocationPosition);
              }, 15);
              return 1;
            },
            clearWatch: () => {},
            getCurrentPosition: (success: PositionCallback) => {
              window.setTimeout(() => {
                success({
                  coords: {
                    latitude: initLat,
                    longitude: initLng,
                    accuracy: 4,
                    altitude: null,
                    altitudeAccuracy: null,
                    heading: null,
                    speed: null,
                    toJSON: () => ({}),
                  },
                  timestamp: Date.now(),
                  toJSON: () => ({}),
                } as GeolocationPosition);
              }, 15);
            },
          },
        });

        type SceneNode = {
          name?: string;
          visible?: boolean;
          isSprite?: boolean;
          position?: { x: number; y: number; z: number };
          scale?: { x: number; y: number; z: number };
          geometry?: { type?: string };
          children?: SceneNode[];
        };

        let camY = 10.0; // Start on a hilltop at Y = 10.0m
        let shownY = camY;
        let camYawRad = 0; // 0 = facing True North (-Z)
        let threeScene: {
          scene: { children: SceneNode[] };
          camera: {
            fov: number;
            aspect: number;
            position: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void };
            rotation: { order: string; set: (x: number, y: number, z: number) => void };
            updateMatrixWorld: (force?: boolean) => void;
          };
          renderer: {
            toneMapping: number;
            toneMappingExposure: number;
            setSize: (w: number, h: number) => void;
            setRenderTarget: (rt: unknown) => void;
          };
        } | null = null;

        (window as unknown as Record<string, unknown>).__horizonDriver = {
          emitTrueNorthCompass: () => {
            const ev = new Event('deviceorientationabsolute') as Event & {
              alpha: number;
              beta: number;
              gamma: number;
              absolute: boolean;
            };
            ev.alpha = (360 + (window as unknown as { __declinationDeg: number }).__declinationDeg) % 360;
            ev.beta = 88;
            ev.gamma = 0;
            ev.absolute = true;
            window.dispatchEvent(ev);
          },
          setCameraPose: (nextYawDegClockwiseFromNorth: number, nextY: number) => {
            // Three.js YXZ rotation.y is counter-clockwise (+left), so clockwise bearing B -> -B
            camYawRad = (-nextYawDegClockwiseFromNorth * Math.PI) / 180;
            camY = nextY;
          },
          inspectHorizonScene: () => {
            if (!threeScene) return null;
            const lootRoots = threeScene.scene.children.filter(
              (c) =>
                Array.isArray(c.children) &&
                c.children.some((ch) => ch.name === 'horizon_sparkle')
            );
            const torusRing = threeScene.scene.children.find(
              (c) => c.geometry?.type === 'TorusGeometry'
            );
            const items = lootRoots.map((root) => {
              const visual = root.children!.find(
                (ch) => ch.name === 'trailhead_coin' || ch.name === 'trailhead_giftcard'
              )!;
              const sparkle = root.children!.find((ch) => ch.name === 'horizon_sparkle')!;
              const pill = root.children!.find((ch) => ch.isSprite)!;
              // farBeacon is the remaining PlaneGeometry mesh that is not horizon_sparkle or groundShadow
              const farBeacon = root.children!.find(
                (ch) =>
                  ch !== visual &&
                  ch !== sparkle &&
                  ch !== pill &&
                  ch.geometry?.type === 'PlaneGeometry' &&
                  (ch.position?.y ?? 0) >= 0
              )!;
              const dx = (root.position?.x ?? 0) - threeScene!.camera.position.x;
              const dz = (root.position?.z ?? 0) - threeScene!.camera.position.z;
              return {
                modelName: visual.name,
                rootY: root.position?.y ?? 0,
                renderHorizDist: Math.hypot(dx, dz),
                bearingDeg: Math.round(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360),
                sparkleVisible: Boolean(sparkle.visible),
                sparkleScale: sparkle.scale?.x ?? 0,
                glowVisible: Boolean(farBeacon?.visible),
                glowScale: farBeacon?.scale?.x ?? 0,
                visualVisible: Boolean(visual.visible),
                visualScale: visual.scale?.x ?? 0,
                pillVisible: Boolean(pill.visible),
              };
            });
            return {
              horizonLineRingVisible: Boolean(torusRing?.visible),
              count: items.length,
              items,
            };
          },
        };

        type PipelineMod = {
          name: string;
          onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
          onStart?: (args: {
            canvas: HTMLCanvasElement;
            canvasWidth: number;
            canvasHeight: number;
          }) => void;
          onUpdate?: (frame: {
            processCpuResult: { reality: { trackingStatus: string } };
          }) => void;
          onRender?: () => void;
          onDetach?: () => void;
        };
        let modules: PipelineMod[] = [];
        let rafId = 0;

        (window as unknown as Record<string, unknown>).XR8 = {
          loadChunk: async () => {},
          XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
          XrController: {
            configure: () => {},
            updateCameraProjectionMatrix: () => {},
            recenter: () => {},
            pipelineModule: () => ({ name: 'reality' }),
          },
          GlTextureRenderer: {
            pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
          },
          Threejs: {
            xrScene: () => threeScene,
            pipelineModule: () => ({
              name: 'threejsrenderer',
              onStart: ({
                canvas,
                canvasWidth,
                canvasHeight,
              }: {
                canvas: HTMLCanvasElement;
                canvasWidth: number;
                canvasHeight: number;
              }) => {
                const THREE = (
                  window as unknown as Record<
                    string,
                    Record<string, new (...args: unknown[]) => unknown>
                  >
                ).THREE;
                const scene = new THREE.Scene() as NonNullable<typeof threeScene>['scene'];
                const camera = new THREE.PerspectiveCamera(
                  60,
                  canvasWidth / canvasHeight,
                  0.05,
                  400
                ) as NonNullable<typeof threeScene>['camera'];
                camera.rotation.order = 'YXZ';
                const renderer = {
                  toneMapping: 0,
                  toneMappingExposure: 1,
                  setSize: (w: number, h: number) => {
                    canvas.width = w;
                    canvas.height = h;
                  },
                  setRenderTarget: () => {},
                };
                renderer.setSize(canvasWidth, canvasHeight);
                threeScene = { scene, camera, renderer };
              },
            }),
          },
          clearCameraPipelineModules: () => {
            modules = [];
          },
          addCameraPipelineModules: (next: PipelineMod[]) => {
            modules.push(...next);
          },
          run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            const fakeGl = {
              SCISSOR_TEST: 0x0c11,
              FRAMEBUFFER: 0x8d40,
              COLOR_BUFFER_BIT: 0x4000,
              isEnabled: () => false,
              disable: () => {},
              enable: () => {},
              bindFramebuffer: () => {},
              colorMask: () => {},
              clearColor: () => {},
              clear: () => {},
            } as unknown as WebGL2RenderingContext;
            modules.forEach((m) =>
              m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
            );
            modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));
            const loop = () => {
              if (threeScene) {
                // Walk downhill rather than dropping 25 ft in one frame
                shownY += Math.max(-0.4, Math.min(0.4, camY - shownY));
                threeScene.camera.position.set(0, shownY, 0);
                threeScene.camera.rotation.set(0, camYawRad, 0);
                threeScene.camera.updateMatrixWorld(true);
              }
              modules.forEach((m) =>
                m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } })
              );
              modules.forEach((m) => m.onRender?.());
              rafId = window.requestAnimationFrame(loop);
            };
            rafId = window.requestAnimationFrame(loop);
          },
          stop: () => {
            window.cancelAnimationFrame(rafId);
            modules.forEach((m) => m.onDetach?.());
            threeScene = null;
          },
        };
      },
      { initLat: baseLat, initLng: baseLng }
    );

    await page.goto(`/hunt/${mockHuntId}/play`);
    await page.getByTestId('ar-join-name').fill('HorizonScout');
    await page.getByTestId('ar-join-phone').fill('5552223333');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { emitTrueNorthCompass: () => void }>)
        .__horizonDriver;
      d.emitTrueNorthCompass();
    });

    // 1) Facing North (0°):
    //  - All 3 quarter-mile+ pins (~480m–540m, beyond camera.far=400m!) render inside the frustum
    //    on the virtual horizon ring (~68–96m) at hilltop phone elevation (~9.88m), with NO literal horizon ring line!
    //  - Off-center pin (21° E) is a generic sparkle ONLY (visualVisible: false, glowVisible: false).
    //  - Centered North Gift Card has a MUCH bigger glow + discernible miniature 3D model + HUD focus badge!
    await expect(page.getByTestId('ar-horizon-focus-badge')).toContainText(
      /Gift Card · 0\.30 mi \(\+1 nearby\)/,
      { timeout: 6000 }
    );
    await expect(page.getByTestId('ar-summon-button')).toBeHidden();

    const northSnap = await page.evaluate(() => {
      const d = (
        window as unknown as Record<
          string,
          {
            inspectHorizonScene: () => {
              horizonLineRingVisible: boolean;
              count: number;
              items: Array<{
                modelName: string;
                rootY: number;
                renderHorizDist: number;
                bearingDeg: number;
                sparkleVisible: boolean;
                sparkleScale: number;
                glowVisible: boolean;
                glowScale: number;
                visualVisible: boolean;
                visualScale: number;
                pillVisible: boolean;
              }>;
            };
          }
        >
      ).__horizonDriver;
      return d.inspectHorizonScene();
    });

    expect(northSnap.horizonLineRingVisible).toBe(false);
    expect(northSnap.count).toBe(3);

    const northEpic = northSnap.items.find((i) => i.modelName === 'trailhead_giftcard')!;
    const peripheryCoin = northSnap.items.find((i) => i.bearingDeg >= 18)!;

    // Projected cleanly inside camera.far (400m) along virtual horizon at phone elevation (10.0 - 0.12 = 9.88m)
    expect(northEpic.renderHorizDist).toBeGreaterThan(68);
    expect(northEpic.renderHorizDist).toBeLessThan(100);
    expect(northEpic.rootY).toBeCloseTo(9.88, 1);

    // Off-center pin is ONLY a generic sparkle (no 3D model, no big glow, no label clutter)
    expect(peripheryCoin.sparkleVisible).toBe(true);
    expect(peripheryCoin.visualVisible).toBe(false);
    expect(peripheryCoin.glowVisible).toBe(false);
    expect(peripheryCoin.pillVisible).toBe(false);

    // Centered pin has expanded glow + enlarged sparkle + discernible miniature 3D model (>10x base 1x scale) + pill
    expect(northEpic.glowVisible).toBe(true);
    expect(northEpic.glowScale).toBeGreaterThan(peripheryCoin.sparkleScale * 3.5);
    expect(northEpic.sparkleScale).toBeGreaterThan(peripheryCoin.sparkleScale * 2.2);
    expect(northEpic.visualVisible).toBe(true);
    expect(northEpic.visualScale).toBeGreaterThan(10);
    expect(northEpic.pillVisible).toBe(true);

    // 2) Scan phone right to bearing 21° East AND descend 25 ft (7.62m) to camera Y = 2.38m:
    //    - Formerly off-center sparkle blooms into big glow + discernible 3D Gold Coin!
    //    - North pins revert to off-center sparkles!
    //    - All horizon objects smoothly adapt down 25 ft to the new phone elevation (~2.26m)!
    await page.evaluate(() => {
      const d = (
        window as unknown as Record<
          string,
          { setCameraPose: (yawDeg: number, y: number) => void }
        >
      ).__horizonDriver;
      d.setCameraPose(21, 2.38);
    });

    await expect(page.getByTestId('ar-horizon-focus-badge')).toContainText(
      /Gold Coin · 0\.34 mi/,
      { timeout: 5000 }
    );

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const d = (
              window as unknown as Record<
                string,
                {
                  inspectHorizonScene: () => {
                    items: Array<{
                      modelName: string;
                      bearingDeg: number;
                      rootY: number;
                      visualVisible: boolean;
                      glowVisible: boolean;
                    }>;
                  };
                }
              >
            ).__horizonDriver;
            const snap = d.inspectHorizonScene();
            const eastCoin = snap.items.find((i) => i.bearingDeg >= 18)!;
            const oldNorth = snap.items.find((i) => i.modelName === 'trailhead_giftcard')!;
            return {
              eastVisual: eastCoin.visualVisible,
              eastGlow: eastCoin.glowVisible,
              oldNorthVisual: oldNorth.visualVisible,
              adaptedToPhoneLevel: Math.abs(eastCoin.rootY - 2.26) < 0.25,
            };
          }),
        { timeout: 5000 }
      )
      .toEqual({
        eastVisual: true,
        eastGlow: true,
        oldNorthVisual: false,
        adaptedToPhoneLevel: true,
      });

    await context.close();
  });

  test('/hunt/[huntId]/play surfaces coarse GPS diagnostics, low-light Gyro fallback, camera-off Walk Saver mode, and Pocket Saver auto-sleep', async ({
    browser,
  }) => {
    const mockHuntId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const mockUserId = 'ffffffff-2222-4333-8444-111111111111';
    const baseLat = 37.7749;
    const baseLng = -122.4194;
    const metersPerDegLat = 110992;

    const context = await browser.newContext({
      viewport: { width: 393, height: 700 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();
    await useMagneticCompass(page, baseLat, baseLng);

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Night Walk Battery Saver Hunt',
          type: 'geolocation',
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-ps', name: 'Trailhead Host' },
          participants: [],
          pins: [
            {
              id: 'ps-pin-1',
              order: 0,
              lat: baseLat + 480 / metersPerDegLat, // 480m (~0.30 mi) North
              lng: baseLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({
          status: 201,
          json: { message: 'Joined', participationId: 'part-ps-1' },
        });
      }
    );

    await page.addInitScript(
      ({ initLat, initLng, mPerLat }) => {
        const watchCallbacks = new Set<PositionCallback>();
        let gpsSeq = 0;

        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            watchPosition: (success: PositionCallback) => {
              watchCallbacks.add(success);
              return watchCallbacks.size;
            },
            clearWatch: () => {},
            getCurrentPosition: () => {},
          },
        });

        let trackingStatus = 'NORMAL';
        let camPitchRad = 0;
        let xr8StopCount = 0;
        let xr8RunCount = 0;
        let threeScene: {
          scene: unknown;
          camera: {
            position: { set: (x: number, y: number, z: number) => void };
            rotation: { order: string; set: (x: number, y: number, z: number) => void };
            updateMatrixWorld: (force?: boolean) => void;
          };
          renderer: {
            toneMapping: number;
            toneMappingExposure: number;
            setSize: (w: number, h: number) => void;
            setRenderTarget: (rt: unknown) => void;
          };
        } | null = null;

        (window as unknown as Record<string, unknown>).__powerDriver = {
          emitGps: (northOffsetMeters: number, accuracy: number) => {
            gpsSeq += 1;
            const pos = {
              coords: {
                latitude: initLat + northOffsetMeters / mPerLat,
                longitude: initLng,
                accuracy,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
                toJSON: () => ({}),
              },
              timestamp: Date.now() + gpsSeq * 50,
              toJSON: () => ({}),
            } as GeolocationPosition;
            watchCallbacks.forEach((cb) => cb(pos));
          },
          emitNorthCompass: () => {
            const ev = new Event('deviceorientationabsolute') as Event & {
              alpha: number;
              beta: number;
              gamma: number;
              absolute: boolean;
            };
            ev.alpha = (360 + (window as unknown as { __declinationDeg: number }).__declinationDeg) % 360;
            ev.beta = 88;
            ev.gamma = 0;
            ev.absolute = true;
            window.dispatchEvent(ev);
          },
          setTrackingStatus: (next: string) => {
            trackingStatus = next;
          },
          setCameraPitchRad: (pitchRad: number) => {
            camPitchRad = pitchRad;
          },
          getStats: () => ({ xr8RunCount, xr8StopCount }),
        };

        type PipelineMod = {
          name: string;
          onAttach?: (args: { GLctx: WebGL2RenderingContext | null }) => void;
          onStart?: (args: {
            canvas: HTMLCanvasElement;
            canvasWidth: number;
            canvasHeight: number;
          }) => void;
          onUpdate?: (frame: {
            processCpuResult: { reality: { trackingStatus: string } };
          }) => void;
          onRender?: () => void;
          onDetach?: () => void;
        };
        let modules: PipelineMod[] = [];
        let rafId = 0;

        (window as unknown as Record<string, unknown>).XR8 = {
          loadChunk: async () => {},
          XrConfig: { device: () => ({ ANY: 'any', MOBILE: 'mobile' }) },
          XrController: {
            configure: () => {},
            updateCameraProjectionMatrix: () => {},
            recenter: () => {},
            pipelineModule: () => ({ name: 'reality' }),
          },
          GlTextureRenderer: {
            pipelineModule: () => ({ name: 'gltexturerenderer', onRender: () => {} }),
          },
          Threejs: {
            xrScene: () => threeScene,
            pipelineModule: () => ({
              name: 'threejsrenderer',
              onStart: ({
                canvas,
                canvasWidth,
                canvasHeight,
              }: {
                canvas: HTMLCanvasElement;
                canvasWidth: number;
                canvasHeight: number;
              }) => {
                const THREE = (
                  window as unknown as Record<
                    string,
                    Record<string, new (...args: unknown[]) => unknown>
                  >
                ).THREE;
                const scene = new THREE.Scene();
                const camera = new THREE.PerspectiveCamera(
                  60,
                  canvasWidth / canvasHeight,
                  0.05,
                  400
                ) as NonNullable<typeof threeScene>['camera'];
                camera.rotation.order = 'YXZ';
                const renderer = {
                  toneMapping: 0,
                  toneMappingExposure: 1,
                  setSize: (w: number, h: number) => {
                    canvas.width = w;
                    canvas.height = h;
                  },
                  setRenderTarget: () => {},
                };
                renderer.setSize(canvasWidth, canvasHeight);
                threeScene = { scene, camera, renderer };
              },
            }),
          },
          clearCameraPipelineModules: () => {
            modules = [];
          },
          addCameraPipelineModules: (next: PipelineMod[]) => {
            modules.push(...next);
          },
          run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            xr8RunCount += 1;
            const fakeGl = {
              SCISSOR_TEST: 0x0c11,
              FRAMEBUFFER: 0x8d40,
              COLOR_BUFFER_BIT: 0x4000,
              isEnabled: () => false,
              disable: () => {},
              enable: () => {},
              bindFramebuffer: () => {},
              colorMask: () => {},
              clearColor: () => {},
              clear: () => {},
            } as unknown as WebGL2RenderingContext;
            modules.forEach((m) =>
              m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
            );
            modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));
            const loop = () => {
              if (threeScene) {
                threeScene.camera.position.set(0, 1.6, 0);
                threeScene.camera.rotation.set(camPitchRad, 0, 0);
                threeScene.camera.updateMatrixWorld(true);
              }
              modules.forEach((m) =>
                m.onUpdate?.({ processCpuResult: { reality: { trackingStatus } } })
              );
              modules.forEach((m) => m.onRender?.());
              rafId = window.requestAnimationFrame(loop);
            };
            rafId = window.requestAnimationFrame(loop);
          },
          stop: () => {
            xr8StopCount += 1;
            window.cancelAnimationFrame(rafId);
            modules.forEach((m) => m.onDetach?.());
            threeScene = null;
          },
        };
      },
      { initLat: baseLat, initLng: baseLng, mPerLat: metersPerDegLat }
    );

    await page.goto(`/hunt/${mockHuntId}/play`);
    await page.getByTestId('ar-join-name').fill('NightScout');
    await page.getByTestId('ar-join-phone').fill('5554443333');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    // 1. Coarse GPS (±2100m, like iOS Chrome with Precise Location OFF) must surface actionable diagnostic!
    await page.evaluate(() => {
      const d = (
        window as unknown as Record<string, { emitGps: (n: number, acc: number) => void; emitNorthCompass: () => void }>
      ).__powerDriver;
      d.emitNorthCompass();
      d.emitGps(0, 2100);
    });
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('Rough location ±2100m', {
      timeout: 5000,
    });
    await expect(page.getByTestId('ar-tracking-hint')).toContainText(/Enable Precise Location/i);

    // 2. Precise GPS arrives (5m) -> live HUD declutters GPS warning chip; Menu shows GPS ±5m & Walk Saver!
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { emitGps: (n: number, acc: number) => void }>)
        .__powerDriver;
      d.emitGps(0, 5);
    });
    await expect(page.getByTestId('ar-gps-status-chip')).toBeHidden({ timeout: 5000 });
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('GPS ±5m', {
      timeout: 5000,
    });
    await expect(page.getByTestId('ar-walk-mode-btn')).toContainText('Walk Saver');
    await page.getByTestId('ar-menu-btn').click();

    // 3. Pocket Saver: pitch camera steeply down at ground (-75° -> camForward.y ~ -0.96) for > 3s
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { setCameraPitchRad: (r: number) => void }>)
        .__powerDriver;
      d.setCameraPitchRad((-75 * Math.PI) / 180);
    });
    await expect(page.getByTestId('ar-pocket-saver-veil')).toBeVisible({ timeout: 6000 });

    // Raise phone back upright -> Pocket Saver wakes instantly!
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { setCameraPitchRad: (r: number) => void }>)
        .__powerDriver;
      d.setCameraPitchRad(0);
    });
    await expect(page.getByTestId('ar-pocket-saver-veil')).toBeHidden({ timeout: 4000 });

    // 4. Low-Light SLAM limited tracking for >= 4s surfaces one-tap Gyro & Walk Saver buttons!
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { setTrackingStatus: (s: string) => void }>)
        .__powerDriver;
      d.setTrackingStatus('LIMITED');
    });
    await expect(page.getByTestId('ar-lowlight-gyro-btn')).toBeVisible({ timeout: 7000 });
    await expect(page.getByTestId('ar-lowlight-walk-btn')).toBeVisible();

    // 5. Tap "Walk Saver (Camera Off)" -> XR8.stop() shuts down camera/SLAM completely,
    //    CompassWalkView shows 0.30 mi, then walking within 80 ft triggers arrival banner & Wake AR Camera!
    await page.getByTestId('ar-lowlight-walk-btn').click();
    await expect(page.getByTestId('ar-compass-walk-view')).toBeVisible();
    await expect(page.getByTestId('ar-walk-distance')).toContainText('0.30 mi');

    const statsAfterWalkEnter = await page.evaluate(() => {
      const d = (
        window as unknown as Record<string, { getStats: () => { xr8RunCount: number; xr8StopCount: number } }>
      ).__powerDriver;
      return d.getStats();
    });
    expect(statsAfterWalkEnter.xr8StopCount).toBeGreaterThanOrEqual(1);

    // Walk within ~20m (66 ft) of the pin (460m North out of 480m) -> arrival banner prompts Wake AR!
    await page.evaluate(() => {
      const d = (
        window as unknown as Record<string, { emitGps: (n: number, acc: number) => void; setTrackingStatus: (s: string) => void }>
      ).__powerDriver;
      d.setTrackingStatus('NORMAL');
      // Two consistent fixes to cleanly pass the two-sample GPS jump filter
      d.emitGps(460, 4);
      d.emitGps(460.5, 4);
    });
    await expect(page.getByTestId('ar-walk-arrival-banner')).toBeVisible({ timeout: 4000 });

    // Wake AR Camera restarts 8th Wall cleanly with zero page refresh!
    await page.getByTestId('ar-wake-camera-btn').click();
    await expect(page.getByTestId('ar-viewport')).toBeVisible({ timeout: 5000 });
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const d = (
              window as unknown as Record<string, { getStats: () => { xr8RunCount: number } }>
            ).__powerDriver;
            return d.getStats().xr8RunCount;
          }),
        { timeout: 5000 }
      )
      .toBeGreaterThanOrEqual(2);

    await context.close();
  });

  test('iOS Safari viewport-fit, non-clipped Join/HUD top row, non-overlapping miniradar, and Chrome-on-iOS (CriOS) guidance & coarse retry guard', async ({
    browser,
  }) => {
    const mockHuntId = 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee';
    const mockUserId = 'ffffffff-1111-4111-8111-ffffffffffff';
    const baseLat = 35.6721;
    const baseLng = -78.7517;

    // Start with a short narrow iPhone viewport (375x540) and Chrome-on-iOS UA to test both
    // tall Join sheet non-clipping AND CriOS-specific guidance & coarse GPS retry handling.
    const context = await browser.newContext({
      viewport: { width: 375, height: 540 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/136.0.0.0 Mobile/15E148 Safari/604.1',
    });
    await context.addInitScript(() => Object.assign(window, { __lootaSkipHowTo: true }));
    const page = await context.newPage();
    await useMagneticCompass(page, baseLat, baseLng);

    await page.route(/\/api\/users(\/|\?|$)/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 200, json: [] });
        return;
      }
      await route.fulfill({ status: 201, json: { message: 'Registered', userId: mockUserId } });
    });

    await page.route(new RegExp(`/api/client/hunts/${mockHuntId}(\\?|$)`), async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          id: mockHuntId,
          name: 'Safari Layout & CriOS Check',
          type: 'geolocation',
          isCompleted: false,
          winnerId: null,
          creator: { id: 'host-safari', name: 'Host' },
          participants: [],
          pins: [
            {
              id: 'safari-pin-1',
              order: 0,
              lat: baseLat + 450 / 111320,
              lng: baseLng,
              objectType: 'coin',
              collectedByUserId: null,
            },
          ],
        },
      });
    });

    await page.route(
      new RegExp(`/api/client/hunts/${mockHuntId}/participants`),
      async (route) => {
        await route.fulfill({ status: 201, json: { message: 'Joined', participantId: 'p-sf' } });
      }
    );

    await page.addInitScript(
      ({ initLat, initLng }) => {
        const makeCoords = (accuracy: number) => ({
          latitude: initLat,
          longitude: initLng,
          accuracy,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON() {
            return this;
          },
        });

        let watchCb: PositionCallback | null = null;
        let currentAccuracy = 3200;

        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            watchPosition: (success: PositionCallback) => {
              watchCb = success;
              window.setTimeout(() => {
                success({
                  coords: makeCoords(currentAccuracy),
                  timestamp: Date.now(),
                  toJSON() {
                    return this;
                  },
                } as GeolocationPosition);
              }, 30);
              return 41;
            },
            clearWatch: () => {},
            getCurrentPosition: (success: PositionCallback) => {
              success({
                coords: makeCoords(currentAccuracy),
                timestamp: Date.now(),
                toJSON() {
                  return this;
                },
              } as GeolocationPosition);
            },
          },
        });

        (window as unknown as Record<string, unknown>).__layoutTestGps = {
          emitPrecise: () => {
            currentAccuracy = 6;
            watchCb?.({
              coords: makeCoords(6),
              timestamp: Date.now(),
              toJSON() {
                return this;
              },
            } as GeolocationPosition);
          },
        };

        // Stub XR8
        type XR8Mod = {
          onStart?: (args: { canvas: HTMLCanvasElement; canvasWidth: number; canvasHeight: number }) => void;
          onAttach?: (args: { GLctx: WebGL2RenderingContext }) => void;
          onUpdate?: (args: { processCpuResult: { reality: { trackingStatus: string } } }) => void;
          onRender?: () => void;
          onDetach?: () => void;
        };
        let modules: XR8Mod[] = [];
        let rafId = 0;
        let threeScene: { scene: unknown; camera: unknown; renderer: unknown } | null = null;

        (window as unknown as Record<string, unknown>).XR8 = {
          loadChunk: async () => {},
          addCameraPipelineModules: (mods: XR8Mod[]) => {
            modules.push(...mods);
          },
          clearCameraPipelineModules: () => {
            modules = [];
          },
          XrController: {
            configure: () => {},
            pipelineModule: () => ({ name: 'xrcontroller' }),
            recenter: () => {},
          },
          GlTextureRenderer: { pipelineModule: () => ({ name: 'gltexturerenderer' }) },
          Threejs: {
            pipelineModule: () => ({ name: 'threejs' }),
            xrScene: () => threeScene,
          },
          run: ({ canvas }: { canvas: HTMLCanvasElement }) => {
            const THREE = (window as unknown as { THREE: typeof import('three') }).THREE;
            const scene = new THREE.Scene();
            const camera = new THREE.PerspectiveCamera(60, 375 / 667, 0.05, 500);
            const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false });
            renderer.setSize(canvas.width, canvas.height, false);
            threeScene = { scene, camera, renderer };
            const fakeGl = {
              SCISSOR_TEST: 0x0c11,
              FRAMEBUFFER: 0x8d40,
              COLOR_BUFFER_BIT: 0x4000,
              isEnabled: () => false,
              disable: () => {},
              enable: () => {},
              bindFramebuffer: () => {},
              colorMask: () => {},
              clearColor: () => {},
              clear: () => {},
            } as unknown as WebGL2RenderingContext;
            modules.forEach((m) =>
              m.onStart?.({ canvas, canvasWidth: canvas.width, canvasHeight: canvas.height })
            );
            modules.forEach((m) => m.onAttach?.({ GLctx: fakeGl }));
            const loop = () => {
              modules.forEach((m) =>
                m.onUpdate?.({ processCpuResult: { reality: { trackingStatus: 'NORMAL' } } })
              );
              modules.forEach((m) => m.onRender?.());
              rafId = window.requestAnimationFrame(loop);
            };
            rafId = window.requestAnimationFrame(loop);
          },
          stop: () => {
            window.cancelAnimationFrame(rafId);
            modules.forEach((m) => m.onDetach?.());
            threeScene = null;
          },
        };
      },
      { initLat: baseLat, initLng: baseLng }
    );

    await page.goto(`/hunt/${mockHuntId}/play`);
    await expect(page.getByTestId('ar-join-screen')).toBeVisible();

    // 1. Viewport meta must include viewport-fit=cover so env(safe-area-inset-*) works on iOS Safari
    const viewportContent = await page
      .locator('meta[name="viewport"]')
      .getAttribute('content');
    expect(viewportContent).toContain('viewport-fit=cover');

    // 2. Chrome-on-iOS tip renders clearly, Join sheet top is NEVER clipped even on a 540px-tall screen,
    //    and .ar-input font-size is >= 16px so iOS Safari never auto-zooms on focus!
    await expect(page.getByTestId('ar-ios-chrome-tip')).toBeVisible();
    await expect(page.getByTestId('ar-ios-chrome-tip')).toContainText('Precise Location');

    const joinMetrics = await page.evaluate(() => {
      const sheet = document.querySelector('.ar-sheet')!;
      const input = document.querySelector('.ar-input')!;
      return {
        sheetTop: sheet.getBoundingClientRect().top,
        inputFontSize: parseFloat(getComputedStyle(input).fontSize),
      };
    });
    expect(joinMetrics.sheetTop).toBeGreaterThanOrEqual(16);
    expect(joinMetrics.inputFontSize).toBeGreaterThanOrEqual(16);

    // Resize to standard iPhone SE/mini portrait (375x667) and enter AR
    await page.setViewportSize({ width: 375, height: 667 });
    await page.getByTestId('ar-join-name').fill('SafariHunter');
    await page.getByTestId('ar-join-phone').fill('5558881111');
    await page.getByTestId('ar-join-live-btn').click();
    await expect(page.getByTestId('ar-active-stage')).toBeVisible();

    // 3. Coarse ±3200m GPS stays in coarse state EVEN after tapping "Retry" (requestFreshGpsFix guard)
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('Rough location ±3200m', {
      timeout: 5000,
    });
    await expect(page.getByTestId('ar-tracking-hint')).toContainText(/Chrome/i);
    await page.getByTestId('ar-gps-status-chip').click();
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('Rough location ±3200m');

    // 4. Emit precise GPS (6m) -> live gameplay HUD stays uncluttered (no provider/GPS/Walk Saver/Align/Tools clutter!)
    await page.evaluate(() => {
      const d = (window as unknown as Record<string, { emitPrecise: () => void }>).__layoutTestGps;
      d.emitPrecise();
    });
    await expect(page.getByTestId('ar-gps-status-chip')).toBeHidden({ timeout: 5000 });
    await expect(page.getByTestId('ar-menu-btn')).toBeVisible();
    await expect(page.getByTestId('ar-miniradar')).toBeVisible();
    await expect(page.getByTestId('ar-compass')).toBeVisible();
    await expect(page.getByTestId('ar-provider-badge')).toBeHidden();
    await expect(page.getByTestId('ar-recenter-btn')).toBeHidden();
    await expect(page.getByTestId('ar-debug-toggle')).toBeHidden();
    await expect(page.getByTestId('ar-walk-mode-btn')).toBeHidden();

    // 5. Verify document viewport lock + zero top/right clipping + zero overlap between Menu row & Mini Radar
    const hudLayout = await page.evaluate(() => {
      const progress = document.querySelector('[data-testid="ar-progress-card"]')!.getBoundingClientRect();
      const menuBtn = document.querySelector('[data-testid="ar-menu-btn"]')!.getBoundingClientRect();
      const exitBtn = document.querySelector('button[aria-label="Exit AR"]')!.getBoundingClientRect();
      const radar = document.querySelector('[data-testid="ar-miniradar"]')!.getBoundingClientRect();
      return {
        locked:
          document.documentElement.classList.contains('ar-viewport-locked') &&
          document.body.classList.contains('ar-viewport-locked'),
        vw: window.innerWidth,
        progress,
        menuBtn,
        exitBtn,
        radar,
      };
    });

    expect(hudLayout.locked).toBe(true);
    expect(hudLayout.progress.top).toBeGreaterThanOrEqual(12);
    expect(hudLayout.progress.left).toBeGreaterThanOrEqual(8);
    expect(hudLayout.menuBtn.top).toBeGreaterThanOrEqual(12);
    expect(hudLayout.exitBtn.top).toBeGreaterThanOrEqual(12);
    expect(hudLayout.exitBtn.right).toBeLessThanOrEqual(hudLayout.vw - 4);
    expect(hudLayout.progress.right).toBeLessThanOrEqual(hudLayout.menuBtn.left);
    expect(hudLayout.radar.top).toBeGreaterThanOrEqual(hudLayout.menuBtn.bottom);
    expect(hudLayout.radar.right).toBeLessThanOrEqual(hudLayout.vw - 4);

    // 6. Verify unified Menu exposes GPS status, Sound/Radar toggles, GPS Alignment submenu, and AR Tools submenu
    await page.getByTestId('ar-menu-btn').click();
    await expect(page.getByTestId('ar-menu-panel')).toBeVisible();
    await expect(page.getByTestId('ar-provider-badge')).toContainText('6DoF SLAM');
    await expect(page.getByTestId('ar-gps-status-chip')).toContainText('GPS ±6m');
    await expect(page.getByTestId('ar-walk-mode-btn')).toBeVisible();
    await expect(page.getByTestId('ar-menu-mute-btn')).toContainText('Sound: ON');
    await page.getByTestId('ar-menu-mute-btn').click();
    await expect(page.getByTestId('ar-menu-mute-btn')).toContainText('Sound: OFF');
    await page.getByTestId('ar-menu-radar-btn').click();
    await expect(page.getByTestId('ar-miniradar')).toBeHidden();
    await page.getByTestId('ar-menu-radar-btn').click();
    await expect(page.getByTestId('ar-miniradar')).toBeVisible();

    // Submenu 1: GPS Alignment
    await page.getByTestId('ar-recenter-btn').click();
    await expect(page.getByTestId('ar-align-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Back to AR menu' }).click();
    await expect(page.getByTestId('ar-menu-panel')).toBeVisible();

    // Submenu 2: AR Tools & Debug
    await page.getByTestId('ar-debug-toggle').click();
    await expect(page.getByTestId('ar-debug-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Close AR tools' }).click();
    await expect(page.getByTestId('ar-debug-panel')).toBeHidden();

    await context.close();
  });
});



