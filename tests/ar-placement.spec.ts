import { expect, test } from '@playwright/test';
import { Euler, Quaternion, Vector3 } from 'three';
import { GeoAnchorEngine } from '../src/lib/ar/geoAnchorEngine';
import { eastNorthToSlamXZ, offsetGpsByEastNorthMeters } from '../src/lib/ar/geoMath';
import { magneticDeclinationDeg } from '../src/lib/ar/magneticDeclination';
import { PoseStabilizer } from '../src/lib/ar/poseStabilizer';

const ORIGIN = { lat: 35.6721, lng: -78.7517 };
const RAD = Math.PI / 180;

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(Math.max(1e-9, next()))) * Math.cos(2 * Math.PI * next());
}

interface WalkOptions {
  seed: number;
  /** Error of the compass, constant for the walk. */
  compassBiasDeg: number;
  /** First GPS fix, off by this much. */
  firstFixError: { east: number; north: number };
  pins: Array<{ id: string; east: number; north: number }>;
  path: (t: number) => { east: number; north: number };
  seconds: number;
}

/** Walks a path with realistic (time-correlated) GPS error and a biased compass. */
function simulateWalk(o: WalkOptions) {
  const gauss = rng(o.seed);
  const engine = new GeoAnchorEngine({
    type: 'geolocation',
    pins: o.pins.map((p, order) => ({
      id: p.id,
      order,
      objectType: 'coin',
      ...offsetGpsByEastNorthMeters(ORIGIN, p.east, p.north),
    })),
  });
  // The AR world starts turned 70 degrees from north, as it would on a real phone
  const slamYaw = 70 * RAD;
  const fps = 30;
  let bias = { ...o.firstFixError };
  let fix = { ...offsetGpsByEastNorthMeters(ORIGIN, bias.east, bias.north), accuracy: 8, timestamp: 1 };
  let worstStepInView = 0;
  const last = new Map<string, { x: number; z: number }>();

  for (let i = 0; i <= o.seconds * fps; i++) {
    const t = i / fps;
    const p = o.path(t);
    const q = o.path(t + 0.2);
    const travel = Math.atan2(q.east - p.east, q.north - p.north);
    const xz = eastNorthToSlamXZ(p.east, p.north, slamYaw);
    const cameraPosition = new Vector3(xz.x, 1.5, xz.z);
    const look = travel - slamYaw;
    const cameraForward = new Vector3(Math.sin(look), 0, -Math.cos(look));
    if (i > 0 && i % fps === 0) {
      bias = { east: bias.east * 0.93 + gauss() * 0.9, north: bias.north * 0.93 + gauss() * 0.9 };
      fix = {
        ...offsetGpsByEastNorthMeters(ORIGIN, p.east + bias.east, p.north + bias.north),
        accuracy: 6,
        timestamp: 1 + i,
      };
    }
    const anchors = engine.update({
      cameraPosition,
      cameraForward,
      gpsFix: fix,
      headingDeg: travel / RAD + o.compassBiasDeg + gauss() * 3,
      dtSec: 1 / fps,
    });
    for (const a of anchors) {
      const before = last.get(a.pinId);
      const dx = a.worldPos.x - cameraPosition.x;
      const dz = a.worldPos.z - cameraPosition.z;
      const d = Math.hypot(dx, dz);
      const seen = (dx * cameraForward.x + dz * cameraForward.z) / d > Math.cos(32 * RAD);
      if (before && seen && d < 7 && t > 6) {
        worstStepInView = Math.max(
          worstStepInView,
          Math.hypot(a.worldPos.x - before.x, a.worldPos.z - before.z)
        );
      }
      last.set(a.pinId, { x: a.worldPos.x, z: a.worldPos.z });
    }
  }
  const errors = o.pins.map((p) => {
    const truth = eastNorthToSlamXZ(p.east, p.north, slamYaw);
    const at = last.get(p.id)!;
    return Math.hypot(at.x - truth.x, at.z - truth.z);
  });
  return { engine, errors, worstStepInView };
}

const field = [
  { id: 'a', east: 60, north: 35 },
  { id: 'b', east: -45, north: 70 },
  { id: 'c', east: 25, north: 90 },
];
/** An L-shaped stroll, the kind the old straight-line calibration never learned from. */
const stroll = (t: number) => {
  const d = t * 1.3;
  return d < 24 ? { east: 0, north: d } : { east: Math.min(d - 24, 30), north: 24 };
};

test('declination matches the published model', () => {
  const date = new Date('2027-01-02T00:00:00Z');
  expect(magneticDeclinationDeg(35.67, -78.75, date)).toBeCloseTo(-9.33, 1);
  expect(magneticDeclinationDeg(47.6, -122.3, date)).toBeCloseTo(14.84, 1);
  expect(magneticDeclinationDeg(51.5, -0.12, date)).toBeCloseTo(1.25, 1);
  expect(magneticDeclinationDeg(NaN, 0)).toBe(0);
});

test('a bad first fix and a biased compass are worked out while walking', () => {
  const errors: number[] = [];
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const run = simulateWalk({
      seed,
      compassBiasDeg: 25,
      firstFixError: { east: 9, north: -7 },
      pins: field,
      path: stroll,
      seconds: 42,
    });
    expect(run.engine.isWalkCalibrated()).toBe(true);
    errors.push(...run.errors);
  }
  errors.sort((a, b) => a - b);
  // These pins start out 30 to 40 m from where they belong, and GPS itself wanders
  // by about 4 m throughout.
  expect(errors[Math.floor(errors.length / 2)]).toBeLessThan(10);
  expect(errors.at(-1)).toBeLessThan(18);
});

test('loot within reach and in view never moves', () => {
  for (const seed of [11, 12, 13]) {
    const run = simulateWalk({
      seed,
      compassBiasDeg: -18,
      firstFixError: { east: 4, north: 4 },
      pins: [{ id: 'near', east: 0, north: 18 }, ...field],
      path: (t) => ({ east: 0, north: Math.min(t * 1.1, 14) }),
      seconds: 60,
    });
    expect(run.worstStepInView).toBe(0);
  }
});

test('raising the phone does not lift the loot, walking downhill does lower it', () => {
  const engine = new GeoAnchorEngine({
    type: 'proximity',
    pins: [{ id: 'coin', directionStr: 'N', distanceFt: 20 }],
  });
  const at = (y: number, z: number, frames: number) => {
    let y1 = 0;
    for (let i = 0; i < frames; i++) {
      [{ worldPos: { y: y1 } }] = engine.update({
        cameraPosition: new Vector3(0, y, z),
        cameraForward: new Vector3(0, 0, -1),
        gpsFix: null,
        headingDeg: 0,
        dtSec: 1 / 30,
      });
    }
    return y1;
  };
  const start = at(1.5, 0, 1);
  expect(at(1.9, 0, 90)).toBe(start);
  for (let z = 0; z <= 10; z += 0.04) at(1.5 - z * 0.2, -z, 1);
  expect(at(-0.5, -10, 1)).toBeLessThan(start - 1.5);
});

// ------------------------------------------------------------------ pose stabiliser

const yawQ = (deg: number) => new Quaternion().setFromEuler(new Euler(0, -deg * RAD, 0));
const DT = 1 / 30;

test('camera tracking loss: the view keeps turning with the gyro and holds its place', () => {
  const pose = new PoseStabilizer();
  // The gyro frame is turned 40 degrees from the SLAM frame
  const feed = (deg: number, x: number, tracked: boolean, slamDeg = deg, slamX = x) =>
    pose.update({
      position: new Vector3(slamX, 1.5, 0),
      quaternion: yawQ(slamDeg),
      gyro: yawQ(deg + 40),
      tracked,
      dtSec: DT,
    });
  for (let i = 0; i < 30; i++) feed(0, i * 0.03, true);
  // SLAM freezes while the player turns 60 degrees
  for (let i = 1; i <= 60; i++) feed(i, 0.87, false, 0);
  const facing = new Vector3(0, 0, -1).applyQuaternion(pose.quaternion);
  expect(Math.atan2(facing.x, -facing.z) / RAD).toBeCloseTo(60, 0);
  expect(pose.position.x).toBeCloseTo(0.87, 2);
});

test('SLAM returning with a shifted, turned origin does not move the player', () => {
  const pose = new PoseStabilizer();
  for (let i = 0; i < 30; i++) {
    pose.update({ position: new Vector3(2, 1.5, -3), quaternion: yawQ(10), gyro: yawQ(10), tracked: true, dtSec: DT });
  }
  for (let i = 0; i < 20; i++) {
    pose.update({ position: new Vector3(2, 1.5, -3), quaternion: yawQ(10), gyro: yawQ(10), tracked: false, dtSec: DT });
  }
  let rebased = false;
  for (let i = 0; i < 60; i++) {
    const result = pose.update({
      position: new Vector3(40, 1.5, 12),
      quaternion: yawQ(150),
      gyro: yawQ(10),
      tracked: true,
      dtSec: DT,
    });
    rebased ||= result.rebased;
  }
  expect(rebased).toBe(true);
  expect(pose.position.distanceTo(new Vector3(2, 1.5, -3))).toBeLessThan(0.05);
  const facing = new Vector3(0, 0, -1).applyQuaternion(pose.quaternion);
  expect(Math.atan2(facing.x, -facing.z) / RAD).toBeCloseTo(10, 0);

  // Walking afterwards still goes the way the player is facing
  for (let i = 1; i <= 30; i++) {
    const step = new Vector3(0, 0, -i * 0.04).applyQuaternion(yawQ(150));
    pose.update({ position: step.add(new Vector3(40, 1.5, 12)), quaternion: yawQ(150), gyro: yawQ(10), tracked: true, dtSec: DT });
  }
  const moved = pose.position.clone().sub(new Vector3(2, 1.5, -3));
  expect(Math.atan2(moved.x, -moved.z) / RAD).toBeCloseTo(10, 0);
});

test('an unannounced relocalisation jump is absorbed, ordinary movement is not', () => {
  const pose = new PoseStabilizer();
  for (let i = 0; i < 60; i++) {
    const { rebased } = pose.update({ position: new Vector3(0, 1.5, -i * 0.05), quaternion: yawQ(i * 4), gyro: yawQ(i * 4), tracked: true, dtSec: DT });
    expect(rebased).toBe(false);
  }
  const before = pose.position.clone();
  const { rebased } = pose.update({ position: new Vector3(3, 1.5, 4), quaternion: yawQ(240), gyro: yawQ(240), tracked: true, dtSec: DT });
  expect(rebased).toBe(true);
  expect(pose.position.distanceTo(before)).toBeLessThan(0.01);
});
