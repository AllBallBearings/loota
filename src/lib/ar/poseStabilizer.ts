/**
 * Keeps the AR camera in one continuous world frame.
 *
 * Web SLAM has two habits that make loot vanish or teleport:
 *  1. It loses tracking for a moment (blank wall, fast pan, shade), and
 *  2. It comes back, or silently relocalises, with its origin shifted or turned.
 *
 * During a loss the camera keeps turning from the gyroscope and holds position
 * (plus any counted footsteps). When SLAM returns with an impossible jump, the
 * jump is absorbed into a fixed correction, so loot stays where the player saw it.
 */

import * as THREE from 'three';
import { normalizeAngleRad } from './geoMath';

const UP = new THREE.Vector3(0, 1, 0);
/** Gyro and SLAM disagreeing by more than this in yaw means SLAM turned, not the phone. */
const YAW_JUMP_RAD = (20 * Math.PI) / 180;
const YAW_JUMP_STEP_RAD = (12 * Math.PI) / 180;
/** Nobody moves a phone faster than this, in metres per second. */
const MAX_PHONE_SPEED = 6;
const RESIDUAL_TAU_SEC = 0.35;
const ROTATION_BLEND_SEC = 0.25;

export interface PoseInput {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** False while the tracker says its pose is unreliable. */
  tracked: boolean;
  /** Fresh device attitude in any gravity-aligned frame, or null. */
  gyro: THREE.Quaternion | null;
  dtSec: number;
  /** Walking distance counted since the previous frame. */
  stepMeters?: number;
}

export interface PoseUpdate {
  /** A jump was absorbed this frame. */
  rebased: boolean;
  /** The pose is estimated from motion sensors rather than the camera. */
  bridging: boolean;
}

/** Rotation of `q` about the vertical axis. */
function twistY(q: THREE.Quaternion): number {
  return normalizeAngleRad(2 * Math.atan2(q.y, q.w));
}

export class PoseStabilizer {
  public readonly position = new THREE.Vector3();
  public readonly quaternion = new THREE.Quaternion();

  private ready = false;
  private corrYaw = 0;
  private corrPos = new THREE.Vector3();
  private residual = new THREE.Vector3();
  private lastTracker = new THREE.Vector3();
  private gyroYaw: number | null = null;
  private lastYawErr = 0;
  private lostSec = 0;
  private slamWeight = 1;

  private readonly trackerPos = new THREE.Vector3();
  private readonly trackerQuat = new THREE.Quaternion();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpV = new THREE.Vector3();

  /** Call after the tracker itself is recentred or restarted. */
  public reset(): void {
    this.ready = false;
    this.corrYaw = 0;
    this.corrPos.set(0, 0, 0);
    this.residual.set(0, 0, 0);
    this.gyroYaw = null;
    this.lastYawErr = 0;
    this.lostSec = 0;
    this.slamWeight = 1;
  }

  public getLostSec(): number {
    return this.lostSec;
  }

  public update(input: PoseInput): PoseUpdate {
    const { gyro, tracked } = input;
    const dt = Math.min(0.25, Math.max(0.001, input.dtSec));
    this.applyCorrection(input);

    if (!this.ready) {
      this.position.copy(this.trackerPos);
      this.quaternion.copy(this.trackerQuat);
      this.lastTracker.copy(this.trackerPos);
      if (!tracked) return { rebased: false, bridging: false };
      this.ready = true;
      this.gyroYaw = gyro ? this.yawAgainst(gyro) : null;
      return { rebased: false, bridging: false };
    }

    const yawErr =
      gyro && this.gyroYaw !== null ? normalizeAngleRad(this.yawAgainst(gyro) - this.gyroYaw) : 0;
    const frameMove = this.trackerPos.distanceTo(this.lastTracker);
    const plausibleMove = 0.5 + MAX_PHONE_SPEED * dt;
    let rebased = false;

    if (!tracked) {
      this.lostSec += dt;
      // Follow the tracker only while it moves like a hand-held phone.
      if (frameMove <= plausibleMove) {
        this.position.add(this.trackerPos).sub(this.lastTracker);
      }
      if (input.stepMeters && frameMove < 0.01) {
        this.tmpV.set(0, 0, -1).applyQuaternion(this.quaternion).setY(0);
        if (this.tmpV.lengthSq() > 0.01) {
          this.position.addScaledVector(this.tmpV.normalize(), input.stepMeters);
        }
      }
    } else {
      const wasLost = this.lostSec > 0;
      const limit = wasLost ? 1.5 + 1.5 * this.lostSec : plausibleMove;
      const expected = wasLost
        ? this.tmpV.copy(this.position)
        : this.tmpV.copy(this.lastTracker);
      const yawJump =
        Math.abs(yawErr) > YAW_JUMP_RAD &&
        (wasLost || Math.abs(normalizeAngleRad(yawErr - this.lastYawErr)) > YAW_JUMP_STEP_RAD);

      if (yawJump) {
        this.corrYaw = normalizeAngleRad(this.corrYaw - yawErr);
        this.corrPos.set(0, 0, 0);
        this.applyCorrection(input);
      }
      if (yawJump || this.trackerPos.distanceTo(expected) > limit) {
        this.corrPos.add(expected).sub(this.trackerPos);
        this.applyCorrection(input);
        rebased = true;
      }
      // Glide, rather than pop, from the estimated position to the tracked one.
      if (wasLost) this.residual.copy(this.position).sub(this.trackerPos);
      this.residual.multiplyScalar(Math.exp(-dt / RESIDUAL_TAU_SEC));
      this.position.copy(this.trackerPos).add(this.residual);
      this.lostSec = 0;

      if (gyro) {
        const now = this.yawAgainst(gyro);
        this.gyroYaw =
          this.gyroYaw === null
            ? now
            : normalizeAngleRad(
                this.gyroYaw + normalizeAngleRad(now - this.gyroYaw) * Math.min(1, dt * 0.8)
              );
        this.lastYawErr = normalizeAngleRad(now - this.gyroYaw);
      }
    }
    this.lastTracker.copy(this.trackerPos);

    const canBridge = gyro !== null && this.gyroYaw !== null;
    const target = tracked || !canBridge ? 1 : 0;
    const step = dt / ROTATION_BLEND_SEC;
    this.slamWeight += Math.max(-step, Math.min(step, target - this.slamWeight));
    this.quaternion.copy(this.trackerQuat);
    if (canBridge && this.slamWeight < 1) {
      this.tmpQ.setFromAxisAngle(UP, this.gyroYaw!).multiply(gyro);
      this.quaternion.slerp(this.tmpQ, 1 - this.slamWeight);
    }
    return { rebased, bridging: !tracked };
  }

  private applyCorrection(input: PoseInput): void {
    this.trackerPos.copy(input.position).applyAxisAngle(UP, this.corrYaw).add(this.corrPos);
    this.trackerQuat.setFromAxisAngle(UP, this.corrYaw).multiply(input.quaternion);
  }

  private yawAgainst(gyro: THREE.Quaternion): number {
    return twistY(this.tmpQ.copy(gyro).invert().premultiply(this.trackerQuat));
  }
}
