/**
 * Universal Zero-Dependency AR Fallback Provider:
 *  - Live rear-camera video feed (getUserMedia environment facing)
 *  - Relative camera rotation. GeoAnchorEngine applies north once at placement.
 *  - Accelerometer step-based Pedestrian Dead Reckoning (PDR) so walking forward
 *    smoothly moves the camera toward coins even without visual SLAM.
 */

import * as THREE from 'three';
import { degreesToRadians, radiansToDegrees } from '../geoMath';
import type { SensorHub } from '../sensorHub';
import type { ARTrackingProvider, ARTrackingProviderCallbacks } from '../types';

const ZEE = new THREE.Vector3(0, 0, 1);
const EULER = new THREE.Euler();
const Q0 = new THREE.Quaternion();
const Q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X

function deviceOrientationToQuaternion(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
  screenOrientDeg: number,
  out: THREE.Quaternion
): THREE.Quaternion {
  const alpha = degreesToRadians(alphaDeg);
  const beta = degreesToRadians(betaDeg);
  const gamma = degreesToRadians(gammaDeg);
  const orient = degreesToRadians(screenOrientDeg);

  EULER.set(beta, alpha, -gamma, 'YXZ');
  out.setFromEuler(EULER);
  out.multiply(Q1); // camera looks out back of phone
  out.multiply(Q0.setFromAxisAngle(ZEE, -orient));
  return out;
}

/** Attitude of the rear camera in the gyro's frame, allowing for how the screen is turned. */
export function readDeviceAttitude(sensorHub: SensorHub, out: THREE.Quaternion): THREE.Quaternion | null {
  const orient = sensorHub.getLatestOrientation();
  if (!orient) return null;
  const screenAngle =
    typeof window.screen?.orientation?.angle === 'number'
      ? window.screen.orientation.angle
      : Number(window.orientation) || 0;
  return deviceOrientationToQuaternion(orient.alpha, orient.beta, orient.gamma, screenAngle, out);
}

// Browser video provides dimensions but no calibrated lens intrinsics.
// Keep the estimated long-axis FOV constant as object-fit: cover crops the feed.
export function coveredVideoFov(width: number, height: number, videoWidth: number, videoHeight: number): number {
  if (!videoWidth || !videoHeight) return 65;
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const fraction = height / (scale * Math.max(videoWidth, videoHeight));
  return 2 * radiansToDegrees(Math.atan(Math.tan(degreesToRadians(65 / 2)) * fraction));
}

export class SensorFusionProvider implements ARTrackingProvider {
  public readonly mode = 'sensor-fusion' as const;

  private sensorHub: SensorHub;
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStep: (() => void) | null = null;
  private healthCleanup: (() => void) | null = null;
  private lastFrameMs = 0;
  private lastVideoTime = -1;
  private lastVideoAdvanceMs = 0;
  private contextLost = false;

  private smoothedQuat = new THREE.Quaternion();
  private hasQuatInit = false;
  private cameraPos = new THREE.Vector3(0, 1.6, 0);
  private targetCameraPos = new THREE.Vector3(0, 1.6, 0);
  private maxDpr = 1.5;
  private targetFps = 60;
  private resizeFn: (() => void) | null = null;
  private stopped = false;

  constructor(sensorHub: SensorHub) {
    this.sensorHub = sensorHub;
  }

  public async start(params: {
    container: HTMLElement;
    canvas: HTMLCanvasElement;
    callbacks: ARTrackingProviderCallbacks;
    maxDpr?: number;
    targetFps?: number;
    onSceneReady: (ctx: {
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      renderer: THREE.WebGLRenderer;
    }) => void;
  }): Promise<void> {
    const { container, canvas, callbacks, maxDpr = 1.5, targetFps = 60, onSceneReady } = params;
    this.maxDpr = Math.max(0.75, Math.min(2, maxDpr));
    this.targetFps = Math.max(4, Math.min(60, targetFps));
    callbacks.onStatusChange?.('initializing', 'Starting camera & sensor fusion…');

    const cleanups: Array<() => void> = [];
    this.contextLost = false;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      callbacks.onCameraInterrupted?.('AR camera graphics paused after screen lock.');
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    cleanups.push(() => canvas.removeEventListener('webglcontextlost', onContextLost, false));

    this.healthCleanup = () => {
      for (const fn of cleanups) fn();
      cleanups.length = 0;
    };

    // 1. Mount rear camera feed behind the transparent WebGL canvas
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (this.stopped) {
          this.stream.getTracks().forEach((track) => track.stop());
          return;
        }
        for (const track of this.stream.getVideoTracks()) {
          const onEnded = () => {
            callbacks.onCameraInterrupted?.('Camera stream paused after screen lock.');
          };
          const onMute = () => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
              callbacks.onCameraInterrupted?.('Camera feed was paused by your device.');
            }
          };
          track.addEventListener('ended', onEnded);
          track.addEventListener('mute', onMute);
          cleanups.push(() => {
            track.removeEventListener('ended', onEnded);
            track.removeEventListener('mute', onMute);
          });
        }
        const video = document.createElement('video');
        video.srcObject = this.stream;
        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.muted = true;
        video.autoplay = true;
        video.style.position = 'absolute';
        video.style.inset = '0';
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        video.style.zIndex = '0';
        container.insertBefore(video, container.firstChild);
        this.videoEl = video;
        this.lastVideoTime = video.currentTime;
        this.lastVideoAdvanceMs = performance.now();
        await video.play().catch(() => {});
      } catch (err) {
        console.warn('[SensorFusionProvider] Camera feed unavailable, continuing in compass mode:', err);
      }
    }

    if (this.stopped) return;
    // 2. Setup Three.js transparent overlay
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'default',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxDpr));
    renderer.setSize(width, height, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(65, width / height, 0.05, 500);
    camera.position.copy(this.cameraPos);
    this.camera = camera;

    onSceneReady({ scene, camera, renderer });

    // Listen for PDR footsteps to smoothly step camera forward along horizontal gaze
    this.unsubStep = this.sensorHub.onStep((stepLenMeters) => {
      if (!this.camera || !this.hasQuatInit) return;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      fwd.y = 0;
      if (fwd.lengthSq() > 0.01) {
        fwd.normalize();
        this.targetCameraPos.addScaledVector(fwd, stepLenMeters);
      }
    });

    const resize = () => {
      if (!this.renderer || !this.camera) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.fov = coveredVideoFov(w, h, this.videoEl?.videoWidth ?? 0, this.videoEl?.videoHeight ?? 0);
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxDpr));
      this.renderer.setSize(w, h, false);
    };
    this.resizeFn = resize;
    if (this.videoEl) this.videoEl.onresize = resize;
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(container);

    callbacks.onStatusChange?.('initializing', 'Waiting for motion access. Check browser permissions.');

    // 3. Render loop with frame-rate independent smoothing + battery-saving frame pacing
    let lastTime = performance.now();
    this.lastFrameMs = lastTime;
    const rawQuat = new THREE.Quaternion();

    const tick = (now: number) => {
      this.rafId = window.requestAnimationFrame(tick);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }

      const minFrameMs = this.targetFps < 60 ? 1000 / Math.max(4, this.targetFps) - 2 : 0;
      if (minFrameMs > 0 && now - lastTime < minFrameMs) {
        return;
      }

      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      this.lastFrameMs = now;
      if (this.videoEl && this.videoEl.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = this.videoEl.currentTime;
        this.lastVideoAdvanceMs = now;
      }

      if (readDeviceAttitude(this.sensorHub, rawQuat)) {
        if (!this.hasQuatInit) {
          this.smoothedQuat.copy(rawQuat);
          this.hasQuatInit = true;
          callbacks.onStatusChange?.('tracking', 'Gyro active · walking distance estimated');
        } else {
          // High-responsiveness slerp removes high-frequency sensor chatter
          const slerpAlpha = 1 - Math.exp(-36 * dt);
          this.smoothedQuat.slerp(rawQuat, slerpAlpha);
        }

        camera.quaternion.copy(this.smoothedQuat);
      }

      // Smoothly interpolate PDR walking position
      const posAlpha = 1 - Math.exp(-8 * dt);
      this.cameraPos.lerp(this.targetCameraPos, posAlpha);
      camera.position.copy(this.cameraPos);

      callbacks.onFrame(dt, camera, scene);
      renderer.render(scene, camera);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  public setMaxDpr(maxDpr: number): void {
    const next = Math.max(0.75, Math.min(2, maxDpr));
    if (Math.abs(next - this.maxDpr) < 0.01) return;
    this.maxDpr = next;
    this.resizeFn?.();
  }

  public setTargetFps(fps: number): void {
    this.targetFps = Math.max(4, Math.min(60, fps));
  }

  public isCameraHealthy(): boolean {
    if (this.contextLost || this.rafId === null) return false;
    const now = performance.now();
    if (this.lastFrameMs > 0 && now - this.lastFrameMs > 2200) return false;
    if (this.stream) {
      const tracks = this.stream.getVideoTracks();
      if (tracks.length > 0 && tracks.every((t) => t.readyState !== 'live' || t.muted)) {
        return false;
      }
    }
    if (this.videoEl) {
      if (this.videoEl.paused || this.videoEl.ended) return false;
      if (this.lastVideoAdvanceMs > 0 && now - this.lastVideoAdvanceMs > 2200) {
        return false;
      }
    }
    return true;
  }

  public recenter(): void {
    this.cameraPos.set(0, 1.6, 0);
    this.targetCameraPos.set(0, 1.6, 0);
  }

  public stop(): void {
    this.stopped = true;
    this.resizeFn = null;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.healthCleanup?.();
    this.healthCleanup = null;
    this.unsubStep?.();
    this.unsubStep = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.onresize = null;
      this.videoEl.remove();
      this.videoEl = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
  }
}
