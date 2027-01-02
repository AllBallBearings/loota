import { expect, test } from "@playwright/test";
import { Vector3 } from "three";
import { coveredVideoFov } from "../src/lib/ar/providers/sensorFusionProvider";
import { GeoAnchorEngine } from "../src/lib/ar/geoAnchorEngine";
import { offsetGpsByEastNorthMeters } from "../src/lib/ar/geoMath";
import { magneticDeclinationDeg } from "../src/lib/ar/magneticDeclination";

const origin = { lat: 35, lng: -78 };
const fix = (east: number, north: number, timestamp: number) => ({
  ...offsetGpsByEastNorthMeters(origin, east, north),
  accuracy: 3,
  timestamp,
});
const pose = {
  cameraPosition: new Vector3(0, 1.6, 0),
  cameraForward: new Vector3(0, 0, -1),
  headingDeg: 0,
  gpsFix: fix(0, 0, 1),
  dtSec: 1 / 60,
};

function geoEngine(north: number) {
  return new GeoAnchorEngine({
    type: "geolocation",
    pins: [{ id: "coin", ...offsetGpsByEastNorthMeters(origin, 0, north) }],
  });
}

test("video crop preserves focal length when switching between portrait and landscape", () => {
  const portrait = coveredVideoFov(390, 844, 720, 1280);
  const landscape = coveredVideoFov(844, 390, 1280, 720);
  expect(portrait).toBeCloseTo(65);
  const focal = (height: number, fov: number) => height / (2 * Math.tan(fov * Math.PI / 360));
  expect(focal(844, portrait)).toBeCloseTo(focal(390, landscape));
  expect(coveredVideoFov(390, 844, 0, 0)).toBe(65);
});

test("nearby loot stays fixed through GPS jumps, walking away, and a full turn", () => {
  const engine = geoEngine(14.5);
  const initial = { ...engine.update(pose)[0].worldPos };
  for (let i = 1; i <= 360; i++) {
    const yaw = i * Math.PI / 180;
    const [pin] = engine.update({
      ...pose,
      cameraPosition: new Vector3(0, 1.6, i / 30),
      cameraForward: new Vector3(Math.sin(yaw), 0, -Math.cos(yaw)),
      headingDeg: i,
      gpsFix: fix(0, i < 120 ? 14.5 : -4, 2 + Math.floor(i / 60)),
    });
    expect(pin.worldPos).toEqual(initial);
    expect(pin.phase).toBe("locked");
  }
  expect(engine.getAnchors()[0].realDistanceMeters).toBeCloseTo(26.5, 1);
});

test("walking between GPS callbacks cannot drag a distant pin along with the camera", () => {
  const engine = geoEngine(24);
  const start = { ...engine.update(pose)[0].worldPos };
  for (let frame = 1; frame <= 100; frame++) {
    const [pin] = engine.update({ ...pose, cameraPosition: new Vector3(0, 1.6, -frame / 10) });
    expect(pin.worldPos).toEqual(start);
  }
  expect(engine.getAnchors()[0].phase).toBe("locked");
  expect(engine.isWalkCalibrated()).toBe(false);
});

test("far corrections are time based and capped even when GPS suddenly reports arrival", () => {
  const replay = (fps: number) => {
    const engine = geoEngine(40);
    let previous = engine.update(pose)[0].worldPos.z;
    let maxSpeed = 0;
    for (let i = 0; i < fps; i++) {
      const [pin] = engine.update({ ...pose, dtSec: 1 / fps, gpsFix: fix(0, 40, 200 + 200 * Math.floor(i * 5 / fps)) });
      maxSpeed = Math.max(maxSpeed, Math.abs(pin.worldPos.z - previous) * fps);
      previous = pin.worldPos.z;
    }
    expect(maxSpeed).toBeGreaterThan(0);
    expect(maxSpeed).toBeLessThanOrEqual(2 + 1e-9);
    return previous;
  };
  expect(Math.abs(replay(120) - replay(30))).toBeLessThan(0.001);
});

test("a compass reading from before a turn cannot rotate the map after it", () => {
  const engine = geoEngine(12);
  const headingTimestamp = Date.now();
  const initial = { ...engine.update({ ...pose, headingTimestamp })[0].worldPos };
  for (let i = 0; i < 60; i++) {
    engine.update({ ...pose, headingTimestamp, cameraForward: new Vector3(1, 0, 0) });
  }
  expect(engine.getSlamToNorthYawDeg()).toBe(0);
  expect(engine.getAnchors()[0].worldPos).toEqual(initial);
});

test("Align uses the new camera yaw and preserves claims, including before first pose", () => {
  const engine = new GeoAnchorEngine({
    type: "proximity",
    pins: [{ id: "coin", directionStr: "N", distanceFt: 10 }],
  });
  engine.syncExternalCollections(new Set(["coin"]));
  engine.realignToMap(pose);
  expect(engine.update(pose)[0].collected).toBe(true);
  engine.recenter();
  const [pin] = engine.update({
    ...pose,
    cameraForward: new Vector3(1, 0, 0),
    cameraPosition: new Vector3(4, 1.6, 2),
    headingDeg: 0,
  });
  expect(pin.worldPos.x).toBeCloseTo(7.048);
  expect(pin.worldPos.z).toBeCloseTo(2);
  expect(pin.collected).toBe(true);
  engine.syncExternalCollections(new Set());
  expect(pin.collected).toBe(false);
});

test("studio keeps proximity pins across format changes and prevents hidden out-of-range loot", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route("**/api/users/**", (route) => route.fulfill({ json: {} }));
  await page.route("https://maps.googleapis.com/**", (route) => route.abort());
  await page.goto("/");
  const mode = page.getByRole("group", { name: "Hunt format" });
  await mode.getByText("Proximity").click();
  const dish = page.locator("#proximity-circle");
  const box = await dish.boundingBox();
  if (!box) throw new Error("Missing radar");
  await dish.click({ position: { x: box.width * 0.8, y: box.height / 2 } });
  await expect(dish.locator(".radar-dot")).toHaveCount(1);
  await mode.getByText("GPS Map").click();
  await mode.getByText("Proximity").click();
  await expect(dish.locator(".radar-dot")).toHaveCount(1);
  const radius = page.getByRole("group", { name: "Proximity radius" });
  await radius.getByText("10ft", { exact: true }).click();
  await expect(radius.locator('[aria-pressed="true"]')).toContainText("100ft");
  await expect(page.getByText(/Remove loot beyond/)).toBeVisible();
});

test("gyro mode waits for usable GPS and separates compass samples from camera rotation", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", { value: undefined });
    Object.defineProperty(navigator, "geolocation", {
      value: {
        getCurrentPosition() {},
        watchPosition(callback: PositionCallback) {
          window.addEventListener("test-fix", (event) => {
            const { accuracy, longitude } = (event as CustomEvent).detail;
            callback({ coords: { latitude: 40, longitude, accuracy }, timestamp: Date.now() } as GeolocationPosition);
          });
          return 1;
        },
        clearWatch() {},
      },
    });
  });
  await page.goto("/ar-lab");
  await page.getByText("GPS Local Lock").click();
  await page.getByTestId("ar-lab-launch-fusion").click();
  await expect(page.getByText(/Waiting for GPS to place/)).toBeVisible();
  const sendFix = (accuracy: number, longitude: number) => page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("test-fix", { detail }));
  }, { accuracy, longitude });
  await sendFix(100, -110);
  await expect(page.getByTestId("ar-viewport")).toHaveCount(0);
  await sendFix(3, -100);
  await expect(page.getByTestId("ar-viewport")).toBeVisible();
  const turn = (relative: number, absolute: number) => page.evaluate(({ relative, absolute }) => {
    const send = (type: string, alpha: number) => {
      window.dispatchEvent(Object.assign(new Event(type), { alpha, beta: 90, gamma: 0 }));
    };
    send("deviceorientation", relative);
    send("deviceorientationabsolute", absolute);
  }, { relative, absolute: absolute + magneticDeclinationDeg(40, -100) });
  await turn(200, 0);
  const north = page.locator('[data-pin-id="lab-geo-1"]');
  await expect(page.getByTestId("ar-summon-button")).toBeVisible();
  await expect.poll(async () => Number(await north.getAttribute("cx"))).toBeCloseTo(50, 1);
  await sendFix(6, -101);
  // GPS accuracy lives in the menu once there is a fix
  await page.getByTestId("ar-menu-btn").click();
  await expect(page.getByText(/GPS ±3m/)).toBeVisible();
  await page.getByTestId("ar-menu-btn").click();
  await turn(110, 270);
  await expect.poll(async () => Number(await north.getAttribute("cx"))).toBeLessThan(47);
  await expect(page.getByTestId("ar-summon-button")).toBeHidden();
  // A magnetometer spike while the camera is still must not move the scene.
  await turn(110, 90);
  await expect(page.getByTestId("ar-summon-button")).toBeHidden();
  await turn(200, 0);
  await expect(page.getByTestId("ar-summon-button")).toBeVisible();
});
