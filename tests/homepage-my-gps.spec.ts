import { test, expect } from '@playwright/test';

test.describe('Homepage My GPS Button', () => {
  test('resets map center & zoom to fresh GPS (maximumAge: 0), falls back to indoor Wi-Fi location on timeout, and updates user GPS dot as user moves', async ({
    page,
  }) => {
    await page.route(/\/api\/users\//, async (route) => {
      await route.fulfill({ status: 404, json: { message: 'Not found' } });
    });

    // Stub Google Maps JS API so tests run deterministically offline without external script requests
    await page.route(/maps\.googleapis\.com\/maps\/api\/js/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
          (function () {
            const state = {
              center: null,
              zoom: null,
              markers: [],
              circles: [],
            };
            window.__mockGMapState = state;

            class LatLng {
              constructor(lat, lng) { this._lat = lat; this._lng = lng; }
              lat() { return this._lat; }
              lng() { return this._lng; }
            }
            class LatLngBounds {
              extend() {}
            }
            class Point {
              constructor(x, y) { this.x = x; this.y = y; }
            }
            class InfoWindow {
              setContent() {}
              open() {}
              close() {}
            }
            class Marker {
              constructor(opts) {
                this.opts = opts || {};
                this.position = opts?.position || null;
                this.map = opts?.map || null;
                this.extra = {};
                state.markers.push(this);
              }
              set(k, v) { this.extra[k] = v; }
              get(k) { return this.extra[k]; }
              setMap(m) { this.map = m; }
              setPosition(p) { this.position = p; }
              getPosition() { return this.position; }
              addListener() {}
            }
            class Circle {
              constructor(opts) {
                this.opts = opts || {};
                this.center = opts?.center || null;
                this.radius = opts?.radius || 0;
                this.map = opts?.map || null;
                state.circles.push(this);
              }
              setMap(m) { this.map = m; }
              setCenter(c) { this.center = c; }
              setRadius(r) { this.radius = r; }
            }
            class Map {
              constructor(_el, opts) {
                state.center = opts?.center || null;
                state.zoom = opts?.zoom || 18;
              }
              setCenter(c) { state.center = c; }
              panTo(c) { state.center = c; }
              setZoom(z) { state.zoom = z; }
              getZoom() { return state.zoom; }
              setMapTypeId() {}
              setOptions() {}
              fitBounds() {}
              addListener() {}
            }

            window.google = {
              maps: {
                Map,
                Marker,
                Circle,
                LatLng,
                LatLngBounds,
                Point,
                InfoWindow,
                MapTypeId: { ROADMAP: 'roadmap', HYBRID: 'hybrid' },
                SymbolPath: { CIRCLE: 0 },
                event: { trigger: () => {}, addListenerOnce: () => {} },
              },
            };
          })();
        `,
      });
    });

    await page.addInitScript(() => {
      // Simulate permission starting in "prompt" state so mount does NOT consume user gesture
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: {
          query: async () => ({ state: 'prompt' }),
        },
      });

      const geoCalls: Array<{ enableHighAccuracy?: boolean; maximumAge?: number }> = [];
      let liveLat = 35.672057;
      let liveLng = -78.751798;
      let liveAcc = 14;
      let simulateIndoorHighAccTimeout = false;

      (window as unknown as Record<string, unknown>).__gpsTestDriver = {
        getCalls: () => geoCalls,
        setLiveCoords: (lat: number, lng: number, acc = 12) => {
          liveLat = lat;
          liveLng = lng;
          liveAcc = acc;
        },
        setIndoorTimeout: (val: boolean) => {
          simulateIndoorHighAccTimeout = val;
        },
      };

      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (
            success: PositionCallback,
            error?: PositionErrorCallback,
            options?: PositionOptions
          ) => {
            geoCalls.push({
              enableHighAccuracy: options?.enableHighAccuracy,
              maximumAge: options?.maximumAge,
            });
            if (simulateIndoorHighAccTimeout && options?.enableHighAccuracy) {
              window.setTimeout(
                () =>
                  error?.({
                    code: 3,
                    message: 'Timeout',
                    PERMISSION_DENIED: 1,
                    POSITION_UNAVAILABLE: 2,
                    TIMEOUT: 3,
                  } as GeolocationPositionError),
                20
              );
              return;
            }
            window.setTimeout(() => {
              success({
                coords: {
                  latitude: liveLat,
                  longitude: liveLng,
                  accuracy: liveAcc,
                  altitude: null,
                  altitudeAccuracy: null,
                  heading: null,
                  speed: null,
                  toJSON: () => ({}),
                },
                timestamp: Date.now(),
                toJSON: () => ({}),
              } as GeolocationPosition);
            }, 25);
          },
        },
      });
    });

    await page.goto('/');
    const myGpsBtn = page.getByTestId('studio-my-gps-btn');
    await expect(myGpsBtn).toBeVisible();

    // Wait for mock Google Map to initialize on default center (NYC) without firing unprompted geolocation
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const m = (window as unknown as Record<string, { center: { lat: number; lng: number } | null }>)
            .__mockGMapState;
          return m?.center ?? null;
        })
      )
      .toEqual({ lat: 40.7128, lng: -74.006 });

    const callsBeforeTap = await page.evaluate(() => {
      const d = (window as unknown as Record<string, { getCalls: () => unknown[] }>).__gpsTestDriver;
      return d.getCalls().length;
    });
    expect(callsBeforeTap).toBe(0);

    // 1. Click "My GPS" -> requests fresh high-accuracy fix (maximumAge: 0), centers map & drops blue GPS dot
    await myGpsBtn.click();
    await expect(page.getByText('Centered on your current GPS location!')).toBeVisible();

    const firstSnap = await page.evaluate(() => {
      const m = (
        window as unknown as Record<
          string,
          {
            center: { lat: number; lng: number };
            zoom: number;
            markers: Array<{ title?: string; opts?: { title?: string }; position: { lat: number; lng: number } }>;
            circles: Array<{ radius: number }>;
          }
        >
      ).__mockGMapState;
      const d = (
        window as unknown as Record<
          string,
          { getCalls: () => Array<{ enableHighAccuracy?: boolean; maximumAge?: number }> }
        >
      ).__gpsTestDriver;
      const userDot = m.markers.find((mk) => mk.opts?.title === 'Your current GPS location');
      return {
        center: m.center,
        zoom: m.zoom,
        calls: d.getCalls(),
        hasUserDot: Boolean(userDot),
        userDotPos: userDot?.position,
        circleCount: m.circles.length,
      };
    });

    expect(firstSnap.calls[0]).toEqual({ enableHighAccuracy: true, maximumAge: 0 });
    expect(firstSnap.center).toEqual({ lat: 35.672057, lng: -78.751798 });
    expect(firstSnap.zoom).toBe(18);
    expect(firstSnap.hasUserDot).toBe(true);
    expect(firstSnap.userDotPos).toEqual({ lat: 35.672057, lng: -78.751798 });
    expect(firstSnap.circleCount).toBe(1);

    // 2. Simulate user walking to a new GPS location indoors (high-accuracy times out -> falls back to Wi-Fi fix!)
    await page.evaluate(() => {
      const d = (
        window as unknown as Record<
          string,
          {
            setLiveCoords: (lat: number, lng: number, acc: number) => void;
            setIndoorTimeout: (v: boolean) => void;
          }
        >
      ).__gpsTestDriver;
      d.setLiveCoords(35.6805, -78.7602, 26);
      d.setIndoorTimeout(true);
    });

    await myGpsBtn.click();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const m = (
            window as unknown as Record<
              string,
              {
                center: { lat: number; lng: number };
                markers: Array<{ opts?: { title?: string }; position: { lat: number; lng: number } }>;
              }
            >
          ).__mockGMapState;
          const userDot = m.markers.find((mk) => mk.opts?.title === 'Your current GPS location');
          return {
            center: m.center,
            userDotPos: userDot?.position,
          };
        })
      )
      .toEqual({
        center: { lat: 35.6805, lng: -78.7602 },
        userDotPos: { lat: 35.6805, lng: -78.7602 },
      });
  });
});
