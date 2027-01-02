'use client';

/**
 * ARViewport — Core Three.js + ARTrackingProvider + GeoAnchorEngine runtime.
 * Shared identically by /ar-lab (real-device tracking test bench) and /hunt/[huntId]/play.
 */

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { HuntData } from '@/types/hunt';
import { AR_GAMEPLAY_CONFIG, type CoinStyle } from '@/lib/ar/experienceConfig';
import { RadarTracker } from '@/lib/ar/radar';
import { GeoAnchorEngine } from '@/lib/ar/geoAnchorEngine';
import { PoseStabilizer } from '@/lib/ar/poseStabilizer';
import {
  createDebugHorizonRing,
  createLootEntityBundle,
  disposeLootResources,
  setupLootLighting,
  type LootEntityBundle,
} from '@/lib/ar/lootModels';
import { formatDistanceFeet, shortestAngleDeltaRad, degreesToRadians, radiansToDegrees } from '@/lib/ar/geoMath';
import { SensorHub } from '@/lib/ar/sensorHub';
import { EighthWallProvider } from '@/lib/ar/providers/eighthWallProvider';
import { SensorFusionProvider, readDeviceAttitude } from '@/lib/ar/providers/sensorFusionProvider';
import { SimulatorProvider } from '@/lib/ar/providers/simulatorProvider';
import { WebXRProvider } from '@/lib/ar/providers/webxrProvider';
import type {
  ARAlignmentController,
  ARHorizonFocusInfo,
  ARPinAnchorState,
  ARTelemetry,
  ARTrackingMode,
  ARTrackingProvider,
  ARTrackingStatus,
  SimulatorInput,
} from '@/lib/ar/types';

export interface ARViewportProps {
  hunt: Pick<HuntData, 'id' | 'type' | 'pins'>;
  sensorHub: SensorHub;
  preferredMode: ARTrackingMode;
  coinStyle: CoinStyle;
  showHorizon: boolean;
  powerSaver?: boolean;
  isSummoning: boolean;
  recenterNonce: number;
  cameraRestartNonce?: number;
  externalCollectedPinIds: Set<string>;
  simulatorInputRef?: React.MutableRefObject<SimulatorInput>;
  alignmentRef?: React.MutableRefObject<ARAlignmentController | null>;
  onTelemetry: (telemetry: ARTelemetry, anchors: ARPinAnchorState[]) => void;
  onPinCollected: (pinId: string, method: 'walkup' | 'summon') => void;
  onFocusChange?: (pinId: string | null) => void;
  onProviderResolved?: (mode: ARTrackingMode, fallbackReason?: string) => void;
  onCameraFrozenChange?: (frozen: boolean, reason?: string) => void;
}

/** How long loot stays on screen after camera tracking drops and no gyro can take over. */
const TRACKING_GRACE_SEC = 1;
/** Tracking blips shorter than this are not worth telling the player about. */
const QUIET_LOSS_SEC = 0.6;
/** After this long without the camera, steps and GPS are allowed to move the map again. */
const LONG_LOSS_SEC = 6;
/** Loot is drawn at least this wide for its distance, which is life size from about 7 m in. */
const MIN_APPARENT_SIZE = 0.07;
const LOOT_SPAN_METERS = 0.48;
const PLACEMENT_MAX_AGE_MS = 120_000;

interface ActiveEntityRecord {
  pinId: string;
  bundle: LootEntityBundle;
  basePos: THREE.Vector3;
  restingYaw: number;
  turning: boolean;
  /** Shown as a horizon sparkle rather than a model. */
  far: boolean;
  /** 0 = sparkle, 1 = model, in between while one fades into the other. */
  nearBlend: number;
  summonStartPos: THREE.Vector3 | null;
  summonInitialDist: number;
  summonProgress: number;
  farBeaconOpacity: number;
  centerScanFactor: number;
  sparklePhase: number;
  projSx: number;
  projSy: number;
  projInFront: boolean;
  projRealDist: number;
  projAzimuth: number;
}

export const ARViewport: React.FC<ARViewportProps> = ({
  hunt,
  sensorHub,
  preferredMode,
  coinStyle,
  showHorizon,
  powerSaver = false,
  isSummoning,
  recenterNonce,
  cameraRestartNonce = 0,
  externalCollectedPinIds,
  simulatorInputRef,
  alignmentRef,
  onTelemetry,
  onPinCollected,
  onFocusChange,
  onProviderResolved,
  onCameraFrozenChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Latest reactive props stored in refs so the 60fps loop never restarts on HUD changes
  const isSummoningRef = useRef(isSummoning);
  const showHorizonRef = useRef(showHorizon);
  const powerSaverRef = useRef(powerSaver);
  const onTelemetryRef = useRef(onTelemetry);
  const onPinCollectedRef = useRef(onPinCollected);
  const onFocusChangeRef = useRef(onFocusChange);
  const onProviderResolvedRef = useRef(onProviderResolved);
  const onCameraFrozenChangeRef = useRef(onCameraFrozenChange);
  const externalCollectedRef = useRef(externalCollectedPinIds);

  useEffect(() => {
    isSummoningRef.current = isSummoning;
  }, [isSummoning]);

  useEffect(() => {
    showHorizonRef.current = showHorizon;
  }, [showHorizon]);

  useEffect(() => {
    powerSaverRef.current = powerSaver;
    providerRef.current?.setMaxDpr?.(powerSaver ? 1.0 : 1.5);
    providerRef.current?.setTargetFps?.(powerSaver ? 30 : 60);
  }, [powerSaver]);

  useEffect(() => {
    onTelemetryRef.current = onTelemetry;
    onPinCollectedRef.current = onPinCollected;
    onFocusChangeRef.current = onFocusChange;
    onProviderResolvedRef.current = onProviderResolved;
    onCameraFrozenChangeRef.current = onCameraFrozenChange;
  }, [onTelemetry, onPinCollected, onFocusChange, onProviderResolved, onCameraFrozenChange]);

  const engineRef = useRef<GeoAnchorEngine | null>(null);
  const providerRef = useRef<ARTrackingProvider | null>(null);
  const recenterRef = useRef<(() => void) | null>(null);
  const coinStyleRef = useRef(coinStyle);
  useEffect(() => {
    coinStyleRef.current = coinStyle;
  }, [coinStyle]);
  const simulatorSensorsRef = useRef<SensorHub | null>(null);
  const activeModeRef = useRef<ARTrackingMode>(preferredMode);
  const lastCameraPosRef = useRef(new THREE.Vector3(0, 1.6, 0));
  const lastCameraFwdRef = useRef(new THREE.Vector3(0, 0, -1));
  const pinsRef = useRef(hunt.pins);
  useEffect(() => {
    pinsRef.current = hunt.pins;
  }, [hunt.pins]);

  // Sync pins collected by other players
  useEffect(() => {
    externalCollectedRef.current = externalCollectedPinIds;
    engineRef.current?.syncExternalCollections(externalCollectedPinIds);
  }, [externalCollectedPinIds]);

  // Imperative zero-refresh map alignment controller exposed to HUD
  useEffect(() => {
    if (!alignmentRef) return;
    alignmentRef.current = {
      realignToMap: async () => {
        const isSim = activeModeRef.current === 'simulator';
        const freshGps = isSim
          ? simulatorSensorsRef.current?.getWeightedGpsFix()
          : await sensorHub.requestFreshGpsFix(2500);
        const gpsToUse = freshGps ?? sensorHub.getWeightedGpsFix();
        engineRef.current?.realignToMap({
          cameraPosition: lastCameraPosRef.current,
          cameraForward: lastCameraFwdRef.current,
          gpsFix: gpsToUse,
          headingDeg: isSim ? null : sensorHub.getSmoothedHeadingDeg() ?? 0,
          resetManualOffset: true,
        });
        return {
          usedFreshGps: Boolean(freshGps),
          accuracyMeters: gpsToUse ? Math.round(gpsToUse.accuracy) : null,
        };
      },
      nudgeYawDeg: (deltaDeg: number) => {
        engineRef.current?.nudgeYawDeg(deltaDeg, lastCameraPosRef.current);
      },
      setManualYawOffsetDeg: (offsetDeg: number) => {
        engineRef.current?.setManualYawOffsetDeg(offsetDeg, lastCameraPosRef.current);
      },
      resetManualYawOffset: () => {
        engineRef.current?.resetManualYawOffset(lastCameraPosRef.current);
      },
    };
    return () => {
      alignmentRef.current = null;
    };
  }, [alignmentRef, sensorHub]);

  // Handle legacy recenterNonce trigger via zero-refresh map realignment
  useEffect(() => {
    if (recenterNonce === 0) return;
    recenterRef.current?.();
  }, [recenterNonce]);

  // Main AR provider + Three.js scene lifecycle
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let disposed = false;
    const initialPins = pinsRef.current;
    const engine = new GeoAnchorEngine({ type: hunt.type, pins: initialPins });
    engine.syncExternalCollections(externalCollectedRef.current);
    engineRef.current = engine;

    if (hunt.type === 'geolocation' && preferredMode !== 'simulator') {
      sensorHub.startGpsWatch();
    }

    // Pick initial GPS origin for Simulator mode (center near first geolocation pin!)
    let simOrigin: { lat: number; lng: number } | undefined;
    if (hunt.type === 'geolocation') {
      const firstGeoPin = initialPins.find(
        (p) => p.lat !== undefined && p.lng !== undefined && !p.collectedByUserId
      );
      if (firstGeoPin && firstGeoPin.lat !== undefined && firstGeoPin.lng !== undefined) {
        // Place virtual player ~7m South of the first pin so it's immediately visible ahead!
        simOrigin = {
          lat: Number(firstGeoPin.lat) - 0.000065,
          lng: Number(firstGeoPin.lng),
        };
      }
    }

    const entities = new Map<string, ActiveEntityRecord>();
    const templates = new Map<string, THREE.Group>();
    let disposeLighting: (() => void) | undefined;
    const simulatorSensors = new SensorHub();
    simulatorSensorsRef.current = simulatorSensors;
    let renderedStyle = coinStyleRef.current;
    let aligned = false;
    let stableSeconds = 0;
    let lostSec = 0;
    const lastTrackedPos = new THREE.Vector3();
    const stabilizer = new PoseStabilizer();
    const attitude = new THREE.Quaternion();
    const rawPos = new THREE.Vector3();
    const rawQuat = new THREE.Quaternion();
    let poseWritten = false;
    let pendingStepMeters = 0;
    let bridging = false;
    let longLoss = false;
    let lastHandoffSec = 0;
    let slowSec = 0;
    let autoDpr = 1.5;
    const unsubSteps = sensorHub.onStep((meters) => {
      pendingStepMeters += meters;
    });
    const radar = new RadarTracker();
    let gpsWarmupElapsedSec = 0;
    let lowLightLimitedSec = 0;
    let loweredPhoneSec = 0;
    let pocketSleeping = false;
    let lastLogicRunMs = 0;
    let accumulatedDt = 0;
    let lastNearestDist = Infinity;
    let lastAdaptiveFps = powerSaverRef.current ? 30 : 60;
    let lastTelemetryStateKey = '';
    let headingSin = 0;
    let headingCos = 0;
    let lastHeadingTime = 0;
    let cameraYawRad = 0;
    const lastWalkUp = new Map<string, number>();
    let horizonRing: THREE.Mesh | null = null;
    let sceneRef: THREE.Scene | null = null;

    let activeMode: ARTrackingMode = preferredMode;
    let status: ARTrackingStatus = 'initializing';
    let statusDetail = 'Starting AR…';

    let focusedPinId: string | null = null;
    let focusedDistanceMeters: number | null = null;
    let summoningPinId: string | null = null;
    let smoothedBearingRad = 0;

    let elapsedSec = 0;
    let frameCount = 0;
    let totalFrames = 0;
    let lastFrameAtMs = 0;
    let fpsAccum = 0;
    let currentFps = 60;
    let lastTelemetryPush = 0;
    let cameraFrozen = false;
    let postStartReady = false;

    const wakeFromPocketSleep = () => {
      if (pocketSleeping || loweredPhoneSec > 0) {
        pocketSleeping = false;
        loweredPhoneSec = 0;
      }
    };
    window.addEventListener('pointerdown', wakeFromPocketSleep, { passive: true });

    const setCameraFrozen = (nextFrozen: boolean, reason?: string) => {
      if (activeMode === 'simulator') return;
      if (nextFrozen === cameraFrozen) return;
      cameraFrozen = nextFrozen;
      onCameraFrozenChangeRef.current?.(nextFrozen, reason);
    };

    const hasBrokenDomCameraVideo = (): boolean => {
      if (typeof document === 'undefined') return false;
      const videos = Array.from(document.querySelectorAll('video'));
      for (const video of videos) {
        const src = video.srcObject as MediaStream | null;
        if (!src || typeof src.getVideoTracks !== 'function') continue;
        const tracks = src.getVideoTracks();
        if (tracks.length > 0 && tracks.every((t) => t.readyState !== 'live' || t.muted)) {
          return true;
        }
        if (video.paused || video.ended) {
          return true;
        }
      }
      return false;
    };

    const camForward = new THREE.Vector3();

    const projected = new THREE.Vector3();
    const toEntity = new THREE.Vector3();

    const createProvider = (mode: ARTrackingMode): ARTrackingProvider => {
      switch (mode) {
        case '8thwall':
          return new EighthWallProvider();
        case 'webxr':
          return new WebXRProvider();
        case 'simulator':
          return new SimulatorProvider(simulatorSensors, simOrigin);
        case 'sensor-fusion':
        default:
          return new SensorFusionProvider(sensorHub);
      }
    };

    const removeEntity = (pinId: string) => {
      const rec = entities.get(pinId);
      if (rec && sceneRef) {
        sceneRef.remove(rec.bundle.root);
        // The cloned visual shares GPU resources with its template.
        rec.bundle.visual.removeFromParent();
        disposeLootResources(rec.bundle.root);
      }
      entities.delete(pinId);
    };

    const resetFocus = () => {
      if (focusedPinId) onFocusChangeRef.current?.(null);
      focusedPinId = null;
      summoningPinId = null;
      isSummoningRef.current = false;
    };

    /** Replaces the tracker's camera pose with one that never jumps or freezes. */
    const stabiliseCamera = (dt: number, camera: THREE.PerspectiveCamera) => {
      // The tracker leaves the camera alone on frames without a result, and then
      // what is there is our own output, not a new measurement.
      const untouched =
        poseWritten &&
        camera.position.equals(stabilizer.position) &&
        camera.quaternion.equals(stabilizer.quaternion);
      if (!untouched) {
        rawPos.copy(camera.position);
        rawQuat.copy(camera.quaternion);
      }
      const orientation = sensorHub.getLatestOrientation();
      const gyro =
        orientation && !orientation.absolute && Date.now() - orientation.timestamp < 250
          ? readDeviceAttitude(sensorHub, attitude)
          : null;
      const pose = stabilizer.update({
        position: rawPos,
        quaternion: rawQuat,
        tracked: status === 'tracking',
        gyro,
        dtSec: dt,
        stepMeters: pendingStepMeters,
      });
      pendingStepMeters = 0;
      camera.position.copy(stabilizer.position);
      camera.quaternion.copy(stabilizer.quaternion);
      poseWritten = true;
      bridging =
        pose.bridging &&
        aligned &&
        status === 'limited' &&
        (gyro !== null || stabilizer.getLostSec() < TRACKING_GRACE_SEC);
      const nowLong = pose.bridging && stabilizer.getLostSec() > LONG_LOSS_SEC;
      if (pose.rebased || (nowLong && !longLoss)) engine.noteTrackingSlip();
      longLoss = nowLong;
    };

    /** A reloaded camera puts loot back where it was instead of starting over. */
    const restorePlacement = (camera: THREE.PerspectiveCamera): boolean => {
      const saved = sensorHub.placementHandoff;
      if (!saved || saved.huntId !== hunt.id) return false;
      const age = Date.now() - saved.at;
      const gyroDeg = sensorHub.getGyroAzimuthDeg();
      if (age > PLACEMENT_MAX_AGE_MS || saved.gyroToNorthDeg === null || gyroDeg === null) return false;
      const headingRad = degreesToRadians(gyroDeg + saved.gyroToNorthDeg);
      const compass = sensorHub.getLatestHeading();
      if (
        !saved.snapshot.manual &&
        compass &&
        Math.abs(shortestAngleDeltaRad(headingRad, degreesToRadians(compass.headingDeg))) > Math.PI / 3
      ) {
        return false;
      }
      // Without GPS there is nothing better than the last position. With it, trust the
      // last position only while the player cannot have walked far.
      if (hunt.type === 'proximity' || age < 20_000) {
        engine.restorePlacement(saved.snapshot, headingRad, camera.position, camForward);
      } else if (!saved.snapshot.manual && saved.snapshot.headingSigmaRad < degreesToRadians(12)) {
        engine.seedHeading(headingRad, saved.snapshot.headingSigmaRad, camForward);
        return false;
      }
      return engine.isPlaced();
    };

    recenterRef.current = () => {
      resetFocus();
      sensorHub.placementHandoff = null;
      stabilizer.reset();
      poseWritten = bridging = longLoss = false;
      providerRef.current?.recenter();
      engine.recenter();
      radar.reset();
      lostSec = 0;
      for (const id of entities.keys()) removeEntity(id);
      aligned = false;
      stableSeconds = 0;
      gpsWarmupElapsedSec = 0;
      lowLightLimitedSec = 0;
      loweredPhoneSec = 0;
      pocketSleeping = false;
      headingSin = headingCos = lastHeadingTime = 0;
      smoothedBearingRad = 0;
      lastWalkUp.clear();
    };

    const triggerCollect = (pinId: string, method: 'walkup' | 'summon') => {
      if (method === 'walkup') lastWalkUp.set(pinId, elapsedSec);
      engine.markCollected(pinId);
      removeEntity(pinId);

      if (focusedPinId === pinId) {
        focusedPinId = null;
        focusedDistanceMeters = null;
        onFocusChangeRef.current?.(null);
      }
      if (summoningPinId === pinId) {
        summoningPinId = null;
      }

      onPinCollectedRef.current(pinId, method);
    };

    const onFrame = (
      rawDt: number,
      camera: THREE.PerspectiveCamera,
      scene: THREE.Scene
    ) => {
      if (disposed) return;

      const nowMs = performance.now();
      totalFrames += 1;
      lastFrameAtMs = nowMs;
      postStartReady = true;

      const simulated = activeMode === 'simulator';
      // Every rendered frame needs the corrected pose, including ones skipped below.
      if (activeMode === '8thwall') stabiliseCamera(rawDt, camera);
      else pendingStepMeters = 0;
      const farMinDistForPower = AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters;
      const shouldThrottle30Fps =
        !simulated &&
        !isSummoningRef.current &&
        (powerSaverRef.current || (aligned && lastNearestDist > farMinDistForPower));
      const desiredFps = pocketSleeping ? 4 : shouldThrottle30Fps ? 30 : 60;
      if (desiredFps !== lastAdaptiveFps) {
        lastAdaptiveFps = desiredFps;
        providerRef.current?.setTargetFps?.(desiredFps);
      }

      accumulatedDt += rawDt;
      const minLogicIntervalMs = pocketSleeping ? 220 : shouldThrottle30Fps ? 30 : 0;
      if (minLogicIntervalMs > 0 && lastLogicRunMs > 0 && nowMs - lastLogicRunMs < minLogicIntervalMs) {
        // Still check if the user raised the phone from Pocket Saver so waking feels instant
        if (pocketSleeping) {
          camera.getWorldDirection(camForward);
          if (camForward.y > -0.65) {
            pocketSleeping = false;
            loweredPhoneSec = 0;
          } else {
            return;
          }
        } else {
          return;
        }
      }
      lastLogicRunMs = nowMs;
      const dt = Math.min(0.25, accumulatedDt);
      accumulatedDt = 0;

      elapsedSec += dt;
      frameCount += 1;

      if (
        cameraFrozen &&
        providerRef.current?.isCameraHealthy?.() !== false &&
        !hasBrokenDomCameraVideo()
      ) {
        setCameraFrozen(false);
      }

      fpsAccum += dt;
      if (fpsAccum >= 0.5) {
        currentFps = Math.round(frameCount / fpsAccum);
        frameCount = 0;
        // A phone that cannot keep up gets fewer pixels; smooth beats sharp in AR.
        slowSec = desiredFps === 60 && currentFps < 26 ? slowSec + fpsAccum : 0;
        if (slowSec >= 3 && autoDpr > 0.9 && !powerSaverRef.current && !simulated) {
          slowSec = 0;
          autoDpr = autoDpr > 1.2 ? 1.15 : 0.9;
          providerRef.current?.setMaxDpr?.(autoDpr);
        }
        fpsAccum = 0;
      }

      // Forward simulator virtual joystick inputs if active
      if (simulatorInputRef?.current && providerRef.current?.setSimulatorInput) {
        providerRef.current.setSimulatorInput(simulatorInputRef.current);
      }

      camera.getWorldDirection(camForward);
      lastCameraPosRef.current.copy(camera.position);
      lastCameraFwdRef.current.copy(camForward);
      const horizontal = Math.hypot(camForward.x, camForward.z);
      if (horizontal > 0.25) cameraYawRad = Math.atan2(camForward.x, -camForward.z);

      // Pocket Saver: auto-dim and throttle when phone is lowered steeply toward ground for >= 3s
      if (!simulated && aligned && !cameraFrozen && !isSummoningRef.current) {
        if (camForward.y < -0.82) {
          loweredPhoneSec += dt;
          if (loweredPhoneSec >= 3.0) {
            pocketSleeping = true;
          }
        } else if (camForward.y > -0.65) {
          loweredPhoneSec = 0;
          pocketSleeping = false;
        }
      } else {
        loweredPhoneSec = 0;
        pocketSleeping = false;
      }

      // Track sustained low-light SLAM failures so HUD can offer a one-tap switch to Gyro mode
      if (activeMode === '8thwall' && status === 'limited' && !cameraFrozen) {
        lowLightLimitedSec += dt;
      } else if (status === 'tracking' || activeMode !== '8thwall') {
        lowLightLimitedSec = 0;
      }

      const sensors = simulated ? simulatorSensors : sensorHub;
      const gpsFix = sensors.getWeightedGpsFix();
      const heading = simulated ? null : sensorHub.getLatestHeading();
      const headingDeg = heading?.headingDeg ?? null;

      // Advance GPS warmup independently of SLAM flickers so dark scenes never trap a valid GPS fix
      if (!aligned && !simulated && gpsFix) {
        gpsWarmupElapsedSec += dt;
      }

      // While the gyro carries the view, loot stays up and the hunt goes on.
      const usable = status === 'tracking' || bridging;
      let waiting = cameraFrozen
        ? 'Camera paused.'
        : pocketSleeping
          ? 'Pocket Saver active · Raise phone to resume AR'
          : !usable
            ? statusDetail
            : '';
      if (cameraFrozen || pocketSleeping || !usable || (!aligned && horizontal < 0.25)) {
        stableSeconds = 0;
        if (!aligned) headingSin = headingCos = lastHeadingTime = 0;
        waiting ||= 'Hold your phone upright to align.';
      } else if (!simulated) {
        stableSeconds += dt;
        if (aligned && stableSeconds < 0.25) waiting = 'Restoring tracking…';
      }
      if (!waiting && !aligned && !simulated && stableSeconds >= 0.3 && restorePlacement(camera)) {
        aligned = true;
      }
      if (!waiting && !aligned && !simulated) {
        // Average paired offsets, not raw compass headings. Turning the phone
        // during setup changes both azimuths together.
        if (heading && heading.timestamp !== lastHeadingTime && heading.accuracyDeg <= 35) {
          const offset = degreesToRadians(heading.headingDeg) - cameraYawRad;
          headingSin = 0.85 * headingSin + Math.sin(offset);
          headingCos = 0.85 * headingCos + Math.cos(offset);
          lastHeadingTime = heading.timestamp;
        }
        const warmup = AR_GAMEPLAY_CONFIG.tracking.gpsWarmupMaxMs / 1000;
        if (
          hunt.type === 'geolocation' &&
          (!gpsFix || (gpsFix.accuracy > 10 && gpsWarmupElapsedSec < warmup))
        ) {
          waiting =
            (!gpsFix && sensors.getGpsError()) ||
            'Waiting for GPS. Check precise location access.';
        } else if (stableSeconds < 0.3 || (!lastHeadingTime && stableSeconds < 1.2)) {
          waiting = 'Hold steady to align.';
        }
      }

      if (horizonRing) {
        horizonRing.visible = !waiting && showHorizonRef.current;
        horizonRing.position.set(camera.position.x, camera.position.y - 0.1, camera.position.z);
      }
      if (waiting) {
        resetFocus();
        // Ride out momentary tracking blips; hide loot only if the loss persists.
        const hideNow =
          !aligned || cameraFrozen || pocketSleeping || lostSec >= TRACKING_GRACE_SEC;
        if (hideNow) {
          for (const rec of entities.values()) rec.bundle.root.visible = false;
        }
        lostSec += dt;
      } else {
        if (aligned && lostSec > 0 && activeMode !== '8thwall') {
          engine.resumeTracking(lastTrackedPos, camera.position, lostSec);
        }
        lostSec = 0;
        lastTrackedPos.copy(camera.position);
      }
      if (renderedStyle !== coinStyleRef.current) {
        renderedStyle = coinStyleRef.current;
        resetFocus();
        for (const id of entities.keys()) removeEntity(id);
      }

      const anchors = waiting ? [] : engine.update({
        cameraPosition: camera.position,
        cameraForward: camForward,
        gpsFix,
        rawGpsFix: sensors.getLatestRawGpsFix(),
        // Without an absolute compass, the current view stands in for north until
        // walking shows where north is.
        headingAccuracyDeg: aligned || lastHeadingTime ? heading?.accuracyDeg : 90,
        learn: !bridging || longLoss,
        headingTimestamp: heading?.timestamp,
        headingDeg: aligned || simulated ? headingDeg : lastHeadingTime
          ? radiansToDegrees(Math.atan2(headingSin, headingCos) + cameraYawRad)
          : 0,
        dtSec: dt,
      });
      if (!waiting) {
        aligned = true;
        if (heading) lastHeadingTime = heading.timestamp;
        if (!simulated && status === 'tracking' && elapsedSec - lastHandoffSec > 1) {
          lastHandoffSec = elapsedSec;
          const snapshot = engine.snapshot(camera.position, camForward);
          const gyroDeg = sensorHub.getGyroAzimuthDeg();
          if (snapshot) {
            sensorHub.placementHandoff = {
              huntId: hunt.id,
              snapshot,
              gyroToNorthDeg:
                gyroDeg === null ? null : radiansToDegrees(snapshot.headingRad) - gyroDeg,
              at: Date.now(),
            };
          }
        }
      }

      // Sync meshes with anchor states — render ALL uncollected objects in the hunt
      // (including 0.25+ miles away) by projecting far anchors onto a virtual horizon ring
      // safely inside the camera frustum while preserving true GPS distances.
      const HORIZON_PROXY_START_METERS = 68;
      let anchorOrderIdx = 0;
      for (const anchor of anchors) {
        if (anchor.collected) {
          if (summoningPinId === anchor.pinId) resetFocus();
          if (entities.has(anchor.pinId)) {
            removeEntity(anchor.pinId);
          }
          continue;
        }

        let rec = entities.get(anchor.pinId);
        if (!rec) {
          const bundle = createLootEntityBundle(
            anchor.objectType,
            renderedStyle,
            templates,
            anchor.rawPin.cardBrand
          );
          bundle.root.position.set(anchor.worldPos.x, anchor.worldPos.y, anchor.worldPos.z);
          scene.add(bundle.root);
          rec = {
            pinId: anchor.pinId,
            bundle,
            basePos: new THREE.Vector3(anchor.worldPos.x, anchor.worldPos.y, anchor.worldPos.z),
            restingYaw: Math.atan2(camera.position.x - anchor.worldPos.x, camera.position.z - anchor.worldPos.z),
            turning: false,
            far: anchor.realDistanceMeters > AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters,
            nearBlend:
              anchor.realDistanceMeters > AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters ? 0 : 1,
            summonStartPos: null,
            summonInitialDist: 0,
            summonProgress: 0,
            farBeaconOpacity: 0,
            centerScanFactor: 0,
            sparklePhase: ((anchor.order ?? anchorOrderIdx) * 1.73) % (Math.PI * 2),
            projSx: -1,
            projSy: -1,
            projInFront: false,
            projRealDist: anchor.realDistanceMeters,
            projAzimuth: 0,
          };
          entities.set(anchor.pinId, rec);
        }
        anchorOrderIdx += 1;

        rec.bundle.root.visible = true;
        // Update basePos when not mid-summon
        if (summoningPinId !== anchor.pinId) {
          rec.basePos.set(anchor.worldPos.x, anchor.worldPos.y, anchor.worldPos.z);
        }
      }

      // Gameplay constants from shared ar-gameplay.json
      const {
        focusRangeMeters,
        degradedGpsFocusRangeMeters,
        degradedGpsThresholdMeters,
        focusHotspot,
        walkUpCollectMeters,
        summonCollectMeters,
        summonSpeedMinMps,
        summonSpeedMaxMps,
        summonScaleMax,
      } = AR_GAMEPLAY_CONFIG.gameplay;

      const effectiveFocusRange =
        hunt.type === 'geolocation' && gpsFix && gpsFix.accuracy > degradedGpsThresholdMeters
          ? degradedGpsFocusRangeMeters
          : focusRangeMeters;

      // Pass 1: Virtual horizon projection, nearest loot, close-range summon focus,
      // and distant horizon scouting focus evaluation.
      let nearestPinId: string | null = null;
      let nearestDist = Infinity;
      let nearestWorldPos: THREE.Vector3 | null = null;

      let bestFocusId: string | null = null;
      let bestFocusDist = Infinity;
      let bestFocusCenterOffset = Infinity;

      let bestHorizonFocusId: string | null = null;
      let bestHorizonFocusDist = Infinity;
      let bestHorizonFocusOffset = Infinity;

      for (const anchor of anchors) {
        if (anchor.collected) continue;
        const rec = entities.get(anchor.pinId);
        if (!rec) continue;

        const isBeingSummoned = summoningPinId === anchor.pinId && isSummoningRef.current;

        // If button was released mid-summon, smoothly snap back to original SLAM position & 1x scale
        if (!isBeingSummoned && rec.summonStartPos) {
          rec.bundle.root.position.copy(rec.summonStartPos);
          rec.bundle.visual.scale.setScalar(1);
          rec.summonStartPos = null;
          rec.summonProgress = 0;
          if (summoningPinId === anchor.pinId) {
            summoningPinId = null;
          }
        }

        const dx = rec.basePos.x - camera.position.x;
        const dz = rec.basePos.z - camera.position.z;
        const dy = rec.basePos.y - camera.position.y;
        const horizDist = Math.hypot(dx, dz);
        const realDist = Math.hypot(horizDist, dy);

        // Project very far objects (> 68m, including 0.25+ miles) onto a virtual horizon ring
        // [68m..96m] inside the camera frustum along their exact horizontal bearing & phone elevation.
        if (!isBeingSummoned) {
          if (horizDist > HORIZON_PROXY_START_METERS) {
            const proxyHorizDist =
              HORIZON_PROXY_START_METERS +
              Math.min(
                28,
                Math.log10(1 + (horizDist - HORIZON_PROXY_START_METERS) * 0.04) * 18
              );
            const ratio = proxyHorizDist / horizDist;
            rec.bundle.root.position.set(
              camera.position.x + dx * ratio,
              rec.basePos.y,
              camera.position.z + dz * ratio
            );
          } else {
            rec.bundle.root.position.copy(rec.basePos);
          }
        }

        if (realDist < nearestDist) {
          nearestDist = realDist;
          nearestPinId = anchor.pinId;
          nearestWorldPos = rec.basePos;
        }

        // Walk-up auto-collect (< 0.25m true distance)
        if (
          !isBeingSummoned &&
          realDist <= walkUpCollectMeters &&
          elapsedSec - (lastWalkUp.get(anchor.pinId) ?? -Infinity) > 5
        ) {
          triggerCollect(anchor.pinId, 'walkup');
          continue;
        }

        toEntity.subVectors(rec.bundle.root.position, camera.position).normalize();
        const forwardDot = camForward.dot(toEntity);
        const inFront = forwardDot > 0.08;
        let sx = -1;
        let sy = -1;
        if (inFront) {
          projected.copy(rec.bundle.root.position).project(camera);
          sx = (projected.x + 1) * 0.5;
          sy = (1 - projected.y) * 0.5;
        }

        rec.projSx = sx;
        rec.projSy = sy;
        rec.projInFront = inFront;
        rec.projRealDist = realDist;
        rec.projAzimuth = horizDist > 1e-4 ? Math.atan2(dx, -dz) : 0;

        // 1) Close-range Summon Focus hotspot evaluation
        // Loot that already has focus keeps it through a shaky hand.
        const held = focusedPinId === anchor.pinId;
        const slack = held ? 0.1 : 0;
        if (inFront && forwardDot > 0.15 && realDist <= effectiveFocusRange * (held ? 1.15 : 1)) {
          if (
            sx >= focusHotspot.xMin - slack &&
            sx <= focusHotspot.xMax + slack &&
            sy >= focusHotspot.yMin - slack &&
            sy <= focusHotspot.yMax + slack
          ) {
            const centerOffset = Math.hypot(sx - 0.5, sy - 0.35) - slack;
            if (
              centerOffset < bestFocusCenterOffset - 0.03 ||
              (Math.abs(centerOffset - bestFocusCenterOffset) <= 0.03 && realDist < bestFocusDist)
            ) {
              bestFocusId = anchor.pinId;
              bestFocusDist = realDist;
              bestFocusCenterOffset = centerOffset;
            }
          }
        }

        // 2) Distant / Horizon Scouting Focus evaluation (> effectiveFocusRange)
        if (
          inFront &&
          forwardDot > 0.15 &&
          realDist > effectiveFocusRange &&
          sx >= 0.34 &&
          sx <= 0.66 &&
          sy >= 0.16 &&
          sy <= 0.80
        ) {
          const hOffset = Math.hypot(sx - 0.5, (sy - 0.44) * 0.65);
          if (
            hOffset < bestHorizonFocusOffset - 0.03 ||
            (Math.abs(hOffset - bestHorizonFocusOffset) <= 0.03 &&
              realDist < bestHorizonFocusDist)
          ) {
            bestHorizonFocusId = anchor.pinId;
            bestHorizonFocusDist = realDist;
            bestHorizonFocusOffset = hOffset;
          }
        }
      }

      // Build horizon focus metadata (including count of pins clustered along the same direction)
      let horizonFocus: ARHorizonFocusInfo | null = null;
      const horizonFocusRec = bestHorizonFocusId ? entities.get(bestHorizonFocusId) ?? null : null;
      if (!bestFocusId && bestHorizonFocusId && horizonFocusRec) {
        const focusAnchor = anchors.find((a) => a.pinId === bestHorizonFocusId);
        if (focusAnchor) {
          const clusterBandRad = degreesToRadians(6);
          let clusterCount = 0;
          for (const a of anchors) {
            if (a.collected) continue;
            const r = entities.get(a.pinId);
            if (!r || r.projRealDist <= effectiveFocusRange) continue;
            if (
              Math.abs(shortestAngleDeltaRad(horizonFocusRec.projAzimuth, r.projAzimuth)) <=
              clusterBandRad
            ) {
              clusterCount += 1;
            }
          }
          horizonFocus = {
            pinId: bestHorizonFocusId,
            objectType: focusAnchor.objectType,
            distanceMeters: horizonFocusRec.projRealDist,
            clusterCount: Math.max(1, clusterCount),
          };
        }
      }

      // Pass 2: Visual presentation — generic horizon sparkles off-center, expanding into a
      // big radiant glow + discernible miniature 3D model + crisp distance pill when centered!
      const farMinDist = AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters;
      for (const anchor of anchors) {
        if (anchor.collected) continue;
        const rec = entities.get(anchor.pinId);
        if (!rec) continue;

        const isBeingSummoned = summoningPinId === anchor.pinId && isSummoningRef.current;
        const realDist = rec.projRealDist;
        const sparkleMat = rec.bundle.horizonSparkle.material as THREE.MeshBasicMaterial;
        const beaconMat = rec.bundle.farBeacon.material as THREE.MeshBasicMaterial;
        const labelMat = rec.bundle.farDistanceSprite.material as THREE.SpriteMaterial;

        // Separate in and out distances, so loot near the limit does not flicker.
        rec.far = realDist > farMinDist * (rec.far ? 0.92 : 1.1);
        const blendStep = dt * 3;
        rec.nearBlend += Math.max(-blendStep, Math.min(blendStep, (rec.far ? 0 : 1) - rec.nearBlend));
        const modelScale = Math.max(1, (realDist * MIN_APPARENT_SIZE) / LOOT_SPAN_METERS);

        if (rec.far && !isBeingSummoned) {
          rec.bundle.groundShadow.visible = false;

          let targetCenterScan = 0;
          if (rec.projInFront) {
            const hx = Math.max(0, Math.min(1, 1 - (Math.abs(rec.projSx - 0.5) - 0.08) / 0.2));
            const hy = Math.max(0, Math.min(1, 1 - (Math.abs(rec.projSy - 0.46) - 0.22) / 0.24));
            const raw = hx * hy;
            targetCenterScan = raw * raw * (3 - 2 * raw);
          }

          const scanRate = Math.min(1, dt * 9);
          rec.centerScanFactor += (targetCenterScan - rec.centerScanFactor) * scanRate;
          const c = rec.centerScanFactor;

          const renderDist = Math.max(1, rec.bundle.root.position.distanceTo(camera.position));
          const vFovRad = (camera.fov * Math.PI) / 180;
          const visibleHeight = 2 * renderDist * Math.tan(vFovRad * 0.5);
          const visibleWidth = visibleHeight * Math.max(0.45, camera.aspect || 0.56);
          const yawToCam = Math.atan2(
            camera.position.x - rec.bundle.root.position.x,
            camera.position.z - rec.bundle.root.position.z
          );
          const backX = -Math.sin(yawToCam);
          const backZ = -Math.cos(yawToCam);

          // 1) Generic twinkling 4-point sparkle along the virtual horizon
          const twinkle = 0.85 + 0.15 * Math.sin(elapsedSec * 3.6 + rec.sparklePhase);
          const sparkleSize = Math.max(1.2, visibleWidth * (0.062 + 0.165 * c) * twinkle);
          rec.bundle.horizonSparkle.visible = rec.projInFront;
          if (rec.projInFront) {
            rec.bundle.horizonSparkle.position.set(backX * 1.1, 0, backZ * 1.1);
            rec.bundle.horizonSparkle.scale.set(sparkleSize, sparkleSize, 1);
            rec.bundle.horizonSparkle.lookAt(camera.position);
            sparkleMat.opacity = Math.min(1, (0.88 + 0.12 * c) * twinkle);
          } else {
            sparkleMat.opacity = 0;
          }

          // 2) Expanded radiant glow when scanned into the center of the view
          const showExpandedGlow = rec.projInFront && c >= 0.03;
          rec.bundle.farBeacon.visible = showExpandedGlow;
          if (showExpandedGlow) {
            const glowW = Math.max(2.6, visibleWidth * (0.06 + 0.25 * c));
            rec.bundle.farBeacon.scale.set(glowW, glowW, 1);
            rec.bundle.farBeacon.position.set(backX * 1.6, glowW * 0.15, backZ * 1.6);
            rec.bundle.farBeacon.rotation.set(0, yawToCam, 0);
            beaconMat.opacity = 0.9 * c;
          } else {
            beaconMat.opacity = 0;
          }

          // 3) Small, clearly discernible 3D model inside the expanded center glow
          const showMiniModel = rec.projInFront && c >= 0.08;
          rec.bundle.visual.visible = showMiniModel;
          if (showMiniModel) {
            const reveal = Math.min(1, (c - 0.08) / 0.92);
            const easedReveal = reveal * reveal * (3 - 2 * reveal);
            const baseSpan = anchor.objectType === 'giftCard' ? 0.44 : 0.48;
            const miniWorldSpan = visibleWidth * (0.035 + 0.085 * easedReveal);
            rec.bundle.visual.scale.setScalar(
              Math.max(1, THREE.MathUtils.lerp(miniWorldSpan / baseSpan, modelScale, rec.nearBlend))
            );
            rec.bundle.visual.rotation.set(
              0.14,
              yawToCam + Math.sin(elapsedSec * 1.5 + rec.sparklePhase) * 0.38,
              0
            );
            rec.restingYaw = yawToCam;
          } else {
            rec.bundle.visual.scale.setScalar(1);
          }

          // 4) Floating distance & cluster badge on the focused center pin (no overlapping clutter)
          const isHorizonFocusWinner = anchor.pinId === bestHorizonFocusId;
          const isNonOverlappingCentered =
            c > 0.45 &&
            (!horizonFocusRec || Math.abs(rec.projSx - horizonFocusRec.projSx) > 0.2);
          const targetPillOpacity =
            rec.projInFront && (isHorizonFocusWinner || isNonOverlappingCentered)
              ? Math.min(1, Math.max(isHorizonFocusWinner ? 0.95 : 0, c * 1.35))
              : 0;

          rec.farBeaconOpacity += (targetPillOpacity - rec.farBeaconOpacity) * Math.min(1, dt * 10);
          const showPill = rec.farBeaconOpacity > 0.03;
          rec.bundle.farDistanceSprite.visible = showPill;
          if (showPill) {
            const labelW = Math.max(3.6, visibleWidth * 0.28);
            const labelH = labelW * (256 / 640);
            rec.bundle.farDistanceSprite.scale.set(labelW, labelH, 1);
            rec.bundle.farDistanceSprite.position.set(
              0,
              visibleWidth * 0.075 + labelH * 0.62,
              0
            );
            const clusterExtra =
              isHorizonFocusWinner && (horizonFocus?.clusterCount ?? 1) > 1
                ? ` +${(horizonFocus?.clusterCount ?? 1) - 1}`
                : '';
            rec.bundle.updateFarDistanceText(`${formatDistanceFeet(realDist)}${clusterExtra}`);
            labelMat.opacity = Math.min(1, rec.farBeaconOpacity);
          } else {
            labelMat.opacity = 0;
          }
        } else {
          // Approaching (< 100 ft): the model itself, life size by the time it can be summoned
          rec.centerScanFactor = 0;
          rec.farBeaconOpacity = 0;
          const fading = rec.nearBlend < 1 && rec.projInFront && !isBeingSummoned;
          rec.bundle.horizonSparkle.visible = fading;
          rec.bundle.farBeacon.visible = false;
          rec.bundle.farDistanceSprite.visible = false;
          sparkleMat.opacity = fading ? 1 - rec.nearBlend : 0;
          beaconMat.opacity = 0;
          labelMat.opacity = 0;
          rec.bundle.visual.visible = true;
          rec.bundle.groundShadow.visible = anchor.phase === 'locked' && !isBeingSummoned;
          if (!isBeingSummoned) {
            rec.bundle.visual.scale.setScalar(modelScale * Math.max(0.15, rec.nearBlend));
            rec.bundle.groundShadow.scale.setScalar(modelScale);
            // A coin seen edge-on disappears. It stays put until the player has walked
            // well round it, then turns to face them without hurry.
            const turn = shortestAngleDeltaRad(
              rec.restingYaw,
              Math.atan2(camera.position.x - rec.basePos.x, camera.position.z - rec.basePos.z)
            );
            if (Math.abs(turn) > 0.6) rec.turning = true;
            else if (Math.abs(turn) < 0.05) rec.turning = false;
            if (rec.turning) rec.restingYaw += turn * (1 - Math.exp(-dt * 1.5));
            rec.bundle.visual.rotation.set(0, rec.restingYaw, 0);
          }
        }

        // Pulse focus halo ring facing the camera (close-range summon focus)
        const ringMat = rec.bundle.focusRing.material as THREE.MeshBasicMaterial;
        const isFocusedOrSummoning =
          focusedPinId === anchor.pinId || summoningPinId === anchor.pinId;
        rec.bundle.focusRing.visible = isFocusedOrSummoning;
        ringMat.opacity = isFocusedOrSummoning ? 0.72 + Math.sin(elapsedSec * 7) * 0.2 : 0;
        if (isFocusedOrSummoning) {
          rec.bundle.focusRing.lookAt(camera.position);
        }
      }

      // Update focused target (keep current lock while actively summoning)
      const nextFocusId =
        isSummoningRef.current && summoningPinId
          ? summoningPinId
          : bestFocusId;

      if (nextFocusId !== focusedPinId) {
        focusedPinId = nextFocusId;
        onFocusChangeRef.current?.(focusedPinId);
      }
      focusedDistanceMeters = focusedPinId
        ? entities.get(focusedPinId)?.bundle.root.position.distanceTo(camera.position) ?? null
        : null;

      // Active Hold-to-Summon physics (exact cubic ease-in curve from loota-mobile!)
      let activeSummonProgress = 0;
      if (isSummoningRef.current && focusedPinId) {
        const rec = entities.get(focusedPinId);
        if (rec) {
          if (summoningPinId !== focusedPinId) {
            summoningPinId = focusedPinId;
            rec.summonStartPos = rec.basePos.clone();
            rec.summonInitialDist = Math.max(
              0.01,
              rec.bundle.root.position.distanceTo(camera.position)
            );
            rec.summonProgress = 0;
          }

          const currentDist = rec.bundle.root.position.distanceTo(camera.position);
          if (currentDist <= summonCollectMeters) {
            triggerCollect(focusedPinId, 'summon');
          } else {
            const traveledRatio = Math.max(
              0,
              Math.min(
                1,
                1 - (currentDist - summonCollectMeters) / Math.max(0.1, rec.summonInitialDist - summonCollectMeters)
              )
            );
            rec.summonProgress = traveledRatio;
            activeSummonProgress = traveledRatio;

            // Cubic ease-in speed: 0.3 -> 4.0 m/s
            const easedSpeed =
              summonSpeedMinMps +
              (summonSpeedMaxMps - summonSpeedMinMps) * Math.pow(traveledRatio, 3);
            const pullDir = toEntity
              .subVectors(camera.position, rec.bundle.root.position)
              .normalize();
            rec.bundle.root.position.addScaledVector(pullDir, easedSpeed * dt);

            // Progressive 1x -> 3x scale up
            const scale = 1 + (summonScaleMax - 1) * traveledRatio;
            rec.bundle.visual.scale.setScalar(scale);
            // Faster excited spin while summoned
            rec.bundle.visual.rotation.y += 4.5 * dt;

            if (rec.bundle.root.position.distanceTo(camera.position) <= summonCollectMeters) {
              triggerCollect(focusedPinId, 'summon');
            }
          }
        }
      } else if (!isSummoningRef.current && summoningPinId) {
        const rec = entities.get(summoningPinId);
        if (rec && rec.summonStartPos) {
          rec.bundle.root.position.copy(rec.summonStartPos);
          rec.bundle.visual.scale.setScalar(1);
          rec.summonStartPos = null;
          rec.summonProgress = 0;
        }
        summoningPinId = null;
      }

      lastNearestDist = nearestDist;

      // Compute relative horizontal bearing to nearest loot for 3D compass needle
      if (nearestWorldPos) {
        const dx = nearestWorldPos.x - camera.position.x;
        const dz = nearestWorldPos.z - camera.position.z;
        const targetBearing = Math.atan2(dx, -dz) - cameraYawRad;
        // Keep the CSS angle continuous across +/-180 degrees.
        const gain = 1 - Math.exp(-AR_GAMEPLAY_CONFIG.tracking.compassSmoothingFactor * 10 * dt);
        smoothedBearingRad += shortestAngleDeltaRad(smoothedBearingRad, targetBearing) * gain;
      }

      // Push throttled telemetry (~4.5 Hz normal, ~2.8 Hz in Battery Saver) to reduce React/SVG churn,
      // while pushing IMMEDIATELY on state transitions (focus lock, summon, tracking/GPS status, low-light, pocket sleep).
      const effectiveStatus: ARTrackingStatus =
        waiting && status === 'tracking'
          ? 'initializing'
          : bridging && stabilizer.getLostSec() < QUIET_LOSS_SEC
            ? 'tracking'
            : status;
      const effectiveGpsStatus = sensors.getGpsStatus();
      const coarseAcc = sensors.getCoarseGpsAccuracy();
      const lowLightSuggested = lowLightLimitedSec >= 4.0;
      const telemetryStateKey = `${effectiveStatus}|${effectiveGpsStatus}|${coarseAcc ?? ''}|${focusedPinId ?? ''}|${horizonFocus?.pinId ?? ''}|${Boolean(summoningPinId && isSummoningRef.current)}|${pocketSleeping}|${lowLightSuggested}|${powerSaverRef.current}|${anchors.length}`;
      const telemetryIntervalMs = powerSaverRef.current || pocketSleeping ? 350 : 220;
      if (
        telemetryStateKey !== lastTelemetryStateKey ||
        nowMs - lastTelemetryPush >= telemetryIntervalMs
      ) {
        lastTelemetryStateKey = telemetryStateKey;
        lastTelemetryPush = nowMs;
        const activeAnchors = anchors.filter((a) => !a.collected);
        const radarState = radar.update({
          live: !waiting,
          anchors: waiting ? engine.getAnchors() : anchors,
          pins: pinsRef.current,
          collectedIds: externalCollectedRef.current,
          cameraPosition: camera.position,
          cameraYawRad,
          yawOffsetRad: degreesToRadians(engine.getSlamToNorthYawDeg()),
          compassDeg: headingDeg,
          gpsFix,
        });
        // Keep the needle and distance readout useful while tracking recovers.
        if (waiting) {
          for (const blip of radarState.blips) {
            const distance = Math.hypot(blip.right, blip.forward);
            if (distance < nearestDist) {
              nearestDist = distance;
              nearestPinId = blip.pinId;
              smoothedBearingRad = Math.atan2(blip.right, blip.forward);
            }
          }
        }
        const telemetryPayload: ARTelemetry = {
          provider: activeMode,
          radar: radarState,
          status: effectiveStatus,
          statusDetail: waiting || statusDetail,
          manualNorth: !simulated && !lastHeadingTime && !engine.isWalkCalibrated(),
          fps: currentFps,
          gpsFix,
          gpsStatus: effectiveGpsStatus,
          gpsError: sensors.getGpsError(),
          coarseGpsAccuracyMeters: coarseAcc,
          headingDeg,
          yawOffsetDeg: engine.getSlamToNorthYawDeg(),
          walkCalibrated: engine.isWalkCalibrated(),
          lockedPinCount: activeAnchors.filter((a) => a.phase === 'locked').length,
          totalActivePins: activeAnchors.length,
          nearestPinId,
          nearestDistanceMeters: Number.isFinite(nearestDist) ? nearestDist : null,
          nearestBearingRad: smoothedBearingRad,
          focusedPinId,
          focusedDistanceMeters,
          horizonFocus,
          lowLightLimitedSec,
          pocketSleeping,
          powerSaver: powerSaverRef.current,
          isSummoning: Boolean(summoningPinId && isSummoningRef.current),
          summonProgress: activeSummonProgress,
          cameraPosition: {
            x: camera.position.x,
            y: camera.position.y,
            z: camera.position.z,
          },
          cameraSlamYawRad: cameraYawRad,
          manualYawOffsetDeg: engine.getManualYawOffsetDeg(),
          effectiveFocusRangeMeters: effectiveFocusRange,
        };

        if (typeof window !== 'undefined') {
          (
            window as unknown as {
              __LOOTA_AR_DEBUG__?: {
                telemetry: ARTelemetry;
                anchors: Array<{
                  pinId: string;
                  phase: 'far' | 'locked';
                  worldPos: { x: number; y: number; z: number };
                  realDistanceMeters: number;
                }>;
              };
            }
          ).__LOOTA_AR_DEBUG__ = {
            telemetry: telemetryPayload,
            anchors: anchors.map((a) => ({
              pinId: a.pinId,
              phase: a.phase,
              worldPos: { ...a.worldPos },
              realDistanceMeters: a.realDistanceMeters,
            })),
          };
        }

        onTelemetryRef.current(telemetryPayload, anchors);
      }
    };

    // Clear any stale frozen banner when starting or reloading the camera
    onCameraFrozenChangeRef.current?.(false);

    let wasHidden = false;
    let resumeEarlyTimer: number | null = null;
    let resumeLateTimer: number | null = null;

    const clearResumeTimers = () => {
      if (resumeEarlyTimer !== null) {
        window.clearTimeout(resumeEarlyTimer);
        resumeEarlyTimer = null;
      }
      if (resumeLateTimer !== null) {
        window.clearTimeout(resumeLateTimer);
        resumeLateTimer = null;
      }
    };

    const evaluateCameraHealth = (framesBeforeCheck?: number, reason?: string) => {
      if (disposed || activeMode === 'simulator') return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

      const providerUnhealthy = providerRef.current?.isCameraHealthy?.() === false;
      const domVideoBroken = hasBrokenDomCameraVideo();
      const renderStalled =
        framesBeforeCheck !== undefined
          ? totalFrames === framesBeforeCheck
          : postStartReady && lastFrameAtMs > 0 && performance.now() - lastFrameAtMs > 2500;

      if (providerUnhealthy || domVideoBroken || renderStalled) {
        setCameraFrozen(
          true,
          reason ?? 'Your camera paused after the screen turned off. Tap below to reload it.'
        );
      }
    };

    const schedulePostResumeCheck = () => {
      clearResumeTimers();
      if (disposed || activeMode === 'simulator') return;
      const framesAtReturn = totalFrames;
      // Fast check catches immediately-ended MediaStreamTracks or lost WebGL contexts
      resumeEarlyTimer = window.setTimeout(() => {
        resumeEarlyTimer = null;
        if (disposed || activeMode === 'simulator') return;
        if (document.visibilityState !== 'visible') return;
        if (providerRef.current?.isCameraHealthy?.() === false || hasBrokenDomCameraVideo()) {
          setCameraFrozen(
            true,
            'Your camera paused when the screen locked. Tap below to reload the live feed.'
          );
        }
      }, 350);

      // Second check catches a frozen render loop or stalled video element after waking up
      resumeLateTimer = window.setTimeout(() => {
        resumeLateTimer = null;
        evaluateCameraHealth(
          framesAtReturn,
          'Camera feed appears frozen after waking your screen. Tap below to reload it.'
        );
      }, 1200);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        clearResumeTimers();
      } else if (document.visibilityState === 'visible' && wasHidden) {
        wasHidden = false;
        schedulePostResumeCheck();
      }
    };

    const onPageHide = () => {
      wasHidden = true;
      clearResumeTimers();
    };

    const onPageShow = () => {
      if (wasHidden) {
        wasHidden = false;
        schedulePostResumeCheck();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    // Periodic watchdog catches mid-session camera freezes (e.g. phone call or iOS Control Center)
    const watchdogInterval = window.setInterval(() => {
      if (!postStartReady || activeMode === 'simulator') return;
      evaluateCameraHealth();
    }, 2000);

    const startWithFallback = async () => {
      // Give mobile browsers a brief moment to release camera hardware when reloading
      if (cameraRestartNonce > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 60));
        if (disposed) return;
      }

      const attemptStart = async (mode: ARTrackingMode): Promise<boolean> => {
        const provider = createProvider(mode);
        engine.setPositionSource(mode === 'sensor-fusion' ? 'steps' : 'camera');
        stabilizer.reset();
        poseWritten = bridging = longLoss = false;
        providerRef.current = provider;
        activeMode = mode;
        activeModeRef.current = mode;

        try {
          await provider.start({
            container,
            canvas,
            maxDpr: powerSaverRef.current ? 1.0 : 1.5,
            targetFps: powerSaverRef.current ? 30 : 60,
            callbacks: {
              onFrame,
              onStatusChange: (nextStatus, detail) => {
                status = nextStatus;
                statusDetail = detail;
              },
              onCameraInterrupted: (reason) => {
                setCameraFrozen(true, reason);
              },
            },
            onSceneReady: ({ scene, renderer }) => {
              sceneRef = scene;
              disposeLighting = setupLootLighting(scene, renderer);
              horizonRing = createDebugHorizonRing();
              scene.add(horizonRing);
            },
          });
          return true;
        } catch (err) {
          console.warn(`[ARViewport] Provider "${mode}" failed:`, err);
          provider.stop();
          return false;
        }
      };

      const started = await attemptStart(preferredMode);
      if (disposed) return;

      if (started) {
        onProviderResolvedRef.current?.(preferredMode);
        return;
      }

      // Automatic graceful degradation chain:
      // webxr -> 8thwall -> sensor-fusion -> simulator
      if (preferredMode === 'webxr') {
        const slamStarted = await attemptStart('8thwall');
        if (disposed) return;
        if (slamStarted) {
          onProviderResolvedRef.current?.('8thwall', 'Switched to browser camera tracking');
          return;
        }
      }
      if (preferredMode === '8thwall' || preferredMode === 'webxr') {
        const sfStarted = await attemptStart('sensor-fusion');
        if (disposed) return;
        if (sfStarted) {
          onProviderResolvedRef.current?.(
            'sensor-fusion',
            `${preferredMode} unavailable — switched to Gyro Sensor Fusion`
          );
          return;
        }
      }

      if (preferredMode !== 'simulator') {
        const simStarted = await attemptStart('simulator');
        if (!disposed && simStarted) {
          onProviderResolvedRef.current?.(
            'simulator',
            'Camera unavailable — running in 3D Simulator mode'
          );
        }
      }
    };

    void startWithFallback();

    return () => {
      disposed = true;
      unsubSteps();
      recenterRef.current = null;
      window.removeEventListener('pointerdown', wakeFromPocketSleep);
      for (const id of entities.keys()) removeEntity(id);
      for (const template of templates.values()) disposeLootResources(template);
      if (horizonRing) disposeLootResources(horizonRing);
      disposeLighting?.();
      clearResumeTimers();
      window.clearInterval(watchdogInterval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      providerRef.current?.stop();
      providerRef.current = null;
      entities.clear();
      horizonRing = null;
      sceneRef = null;
    };
  }, [
    hunt.id,
    hunt.type,
    preferredMode,
    sensorHub,
    simulatorInputRef,
    cameraRestartNonce,
  ]);

  return (
    <div ref={containerRef} className="ar-canvas-wrap" data-testid="ar-viewport">
      <canvas key={cameraRestartNonce} ref={canvasRef} className="ar-canvas" />
    </div>
  );
};
