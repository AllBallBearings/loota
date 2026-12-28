import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { GeoAnchorEngine } from '../src/lib/ar/geoAnchorEngine';
import { RadarTracker } from '../src/lib/ar/radar';
import { offsetGpsByEastNorthMeters } from '../src/lib/ar/geoMath';

const ORIGIN = { lat: 35.6721, lng: -78.7517 };
const gps = { ...ORIGIN, accuracy: 8, timestamp: 1 };
const pins = [
  { id: 'near', order: 0, ...offsetGpsByEastNorthMeters(ORIGIN, 0, 10), objectType: 'giftCard' },
  { id: 'far', order: 1, ...offsetGpsByEastNorthMeters(ORIGIN, 0, 25), objectType: 'coin' },
];
const camera = new THREE.Vector3(0, 1.6, 0);
const forward = new THREE.Vector3(0, 0, -1);

/** Runs the engine at 30 Hz with a compass that reports `heading(seconds)`. */
function run(engine: GeoAnchorEngine, seconds: number, start: number, heading: (s: number) => number) {
  for (let i = 1; i <= seconds * 30; i++) {
    engine.update({
      cameraPosition: camera,
      cameraForward: forward,
      gpsFix: gps,
      headingDeg: heading(i / 30),
      dtSec: 1 / 30,
    });
  }
}

test('a swinging indoor compass does not drag settled loot around', () => {
  const engine = new GeoAnchorEngine({ type: 'geolocation', pins });
  run(engine, 6, 0, () => 0);
  // 40 degree swings either way, flipping every 3 seconds, for a minute
  let worst = 0;
  for (let s = 0; s < 20; s++) {
    run(engine, 3, 0, () => (s % 2 ? 320 : 40));
    worst = Math.max(worst, Math.abs(engine.getSlamToNorthYawDeg()));
  }
  expect(worst).toBeLessThan(8);
});

test('a lasting compass correction still arrives, moving near and far pins together', () => {
  const engine = new GeoAnchorEngine({ type: 'geolocation', pins });
  run(engine, 6, 0, () => 0);
  run(engine, 90, 0, () => 60);
  expect(engine.getSlamToNorthYawDeg()).toBeGreaterThan(45);
  const [near, far] = engine.getAnchors();
  expect(Math.atan2(near.worldPos.x, near.worldPos.z)).toBeCloseTo(
    Math.atan2(far.worldPos.x, far.worldPos.z),
    3
  );
});

test('a camera origin jump after tracking loss keeps pins in place around the player', () => {
  const engine = new GeoAnchorEngine({ type: 'geolocation', pins });
  run(engine, 1, 0, () => 0);
  const before = { ...engine.getAnchors()[0].worldPos };
  engine.resumeTracking(camera, new THREE.Vector3(20, 1.6, 5), 2);
  const after = engine.getAnchors()[0].worldPos;
  expect(after.x - before.x).toBeCloseTo(20);
  expect(after.z - before.z).toBeCloseTo(5);
  // An ordinary step during a short blip changes nothing
  engine.resumeTracking(camera, new THREE.Vector3(1, 1.6, 0), 1);
  expect(engine.getAnchors()[0].worldPos).toEqual(after);
});

test('radar stays populated before alignment and through a tracking loss', () => {
  const radar = new RadarTracker();
  const base = {
    pins,
    collectedIds: new Set<string>(),
    cameraPosition: camera,
    cameraYawRad: 0,
    yawOffsetRad: 0,
    gpsFix: gps,
  };

  const unaligned = radar.update({ ...base, live: false, anchors: [], compassDeg: 90 });
  expect(unaligned.blips).toHaveLength(2);
  // Facing east, a pin to the north is on the left
  expect(unaligned.blips[0].right).toBeCloseTo(-10, 0);

  const engine = new GeoAnchorEngine({ type: 'geolocation', pins });
  run(engine, 1, 0, () => 0);
  const live = radar.update({ ...base, live: true, anchors: engine.getAnchors(), compassDeg: 30 });
  expect(live.blips[0].forward).toBeCloseTo(10, 0);

  // Tracking drops: dots hold still, then follow a 90 degree turn of the compass
  const held = radar.update({ ...base, live: false, anchors: [], compassDeg: 30 });
  expect(held.blips[0].forward).toBeCloseTo(10, 0);
  const turned = radar.update({ ...base, live: false, anchors: [], compassDeg: 120 });
  expect(turned.blips[0].right).toBeCloseTo(-10, 0);

  const claimed = radar.update({
    ...base,
    live: false,
    anchors: [],
    compassDeg: 30,
    collectedIds: new Set(['near']),
  });
  expect(claimed.blips.map((b) => b.pinId)).toEqual(['far']);
});
