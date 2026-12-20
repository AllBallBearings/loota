'use client';

/**
 * ARViewport — Core Three.js + ARTrackingProvider + GeoAnchorEngine runtime.
 * Shared identically by /ar-lab (real-device tracking test bench) and /hunt/[huntId]/play.
 */

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { HuntData } from '@/types/hunt';
import { AR_GAMEPLAY_CONFIG, type CoinStyle } from '@/lib/ar/experienceConfig';
import { GeoAnchorEngine } from '@/lib/ar/geoAnchorEngine';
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
import { SensorFusionProvider } from '@/lib/ar/providers/sensorFusionProvider';
import { SimulatorProvider } from '@/lib/ar/providers/simulatorProvider';
import { WebXRProvider } from '@/lib/ar/providers/webxrProvider';
import type {
  ARAlignmentController,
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

interface ActiveEntityRecord {
  pinId: string;
  bundle: LootEntityBundle;
  basePos: THREE.Vector3;
  restingYaw: number;
  summonStartPos: THREE.Vector3 | null;
  summonInitialDist: number;
  summonProgress: number;
  farBeaconOpacity: number;
}

export const ARViewport: React.FC<ARViewportProps> = ({
  hunt,
  sensorHub,
  preferredMode,
  coinStyle,
  showHorizon,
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
    const distantPosition = new THREE.Vector3();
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

    recenterRef.current = () => {
      resetFocus();
      providerRef.current?.recenter();
      engine.recenter();
      for (const id of entities.keys()) removeEntity(id);
      aligned = false;
      stableSeconds = 0;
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
      dt: number,
      camera: THREE.PerspectiveCamera,
      scene: THREE.Scene
    ) => {
      if (disposed) return;

      elapsedSec += dt;
      frameCount += 1;
      totalFrames += 1;
      lastFrameAtMs = performance.now();
      postStartReady = true;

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

      const simulated = activeMode === 'simulator';
      const sensors = simulated ? simulatorSensors : sensorHub;
      const gpsFix = sensors.getWeightedGpsFix();
      const heading = simulated ? null : sensorHub.getLatestHeading();
      const headingDeg = heading?.headingDeg ?? null;
      let waiting = cameraFrozen ? 'Camera paused.' : status !== 'tracking' ? statusDetail : '';
      if (cameraFrozen || status !== 'tracking' || (!aligned && horizontal < 0.25)) {
        stableSeconds = 0;
        if (!aligned) headingSin = headingCos = lastHeadingTime = 0;
        waiting ||= 'Hold your phone upright to align.';
      } else if (!simulated) {
        stableSeconds += dt;
        if (aligned && stableSeconds < 0.25) waiting = 'Restoring tracking…';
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
        if (hunt.type === 'geolocation' && (!gpsFix || (gpsFix.accuracy > 10 && stableSeconds < warmup))) {
          waiting = 'Waiting for GPS. Check precise location access.';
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
        for (const rec of entities.values()) rec.bundle.root.visible = false;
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
        // Without an absolute compass, Align treats the current view as north.
        rawGpsFix: sensors.getLatestRawGpsFix(),
        headingAccuracyDeg: heading?.accuracyDeg,
        headingTimestamp: heading?.timestamp,
        headingDeg: aligned || simulated ? headingDeg : lastHeadingTime
          ? radiansToDegrees(Math.atan2(headingSin, headingCos) + cameraYawRad)
          : 0,
        dtSec: dt,
      });
      if (!waiting) {
        aligned = true;
        if (heading) lastHeadingTime = heading.timestamp;
      }

      // Sync meshes with anchor states
      for (const anchor of anchors) {
        if (anchor.collected || anchor.realDistanceMeters > AR_GAMEPLAY_CONFIG.tracking.farBeaconMaxRenderDistanceMeters) {
          if (summoningPinId === anchor.pinId) resetFocus();
          if (entities.has(anchor.pinId)) {
            removeEntity(anchor.pinId);
          }
          continue;
        }

        let rec = entities.get(anchor.pinId);
        if (!rec) {
          const bundle = createLootEntityBundle(anchor.objectType, renderedStyle, templates);
          bundle.root.position.set(anchor.worldPos.x, anchor.worldPos.y, anchor.worldPos.z);
          scene.add(bundle.root);
          rec = {
            pinId: anchor.pinId,
            bundle,
            basePos: new THREE.Vector3(anchor.worldPos.x, anchor.worldPos.y, anchor.worldPos.z),
            restingYaw: Math.atan2(camera.position.x - anchor.worldPos.x, camera.position.z - anchor.worldPos.z),
            summonStartPos: null,
            summonInitialDist: 0,
            summonProgress: 0,
            farBeaconOpacity: 0,
          };
          entities.set(anchor.pinId, rec);
        }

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

      // Nearest loot + screen-space focus hotspot evaluation
      let nearestPinId: string | null = null;
      let nearestDist = Infinity;
      let nearestWorldPos: THREE.Vector3 | null = null;

      let bestFocusId: string | null = null;
      let bestFocusDist = Infinity;
      let bestFocusCenterOffset = Infinity;

      for (const anchor of anchors) {
        if (anchor.collected) continue;
        const rec = entities.get(anchor.pinId);
        // Keep compass guidance for out-of-range pins without allocating meshes.
        if (!rec) {
          if (anchor.realDistanceMeters < nearestDist) {
            nearestDist = anchor.realDistanceMeters;
            nearestPinId = anchor.pinId;
            nearestWorldPos = distantPosition.copy(anchor.worldPos);
          }
          continue;
        }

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

        // Keep a stable reference against the camera feed. Only animate
        // the model during an intentional summon.
        if (!isBeingSummoned) {
          rec.bundle.visual.rotation.y = rec.restingYaw;
          rec.bundle.root.position.copy(rec.basePos);
        }

        // Distance from live camera
        const dist = rec.bundle.root.position.distanceTo(camera.position);

        // Soft fading distant glow + distance badge:
        // Only appears for truly distant outdoor pins (> 30.48m / 100 ft)
        // AND only when the pin is inside the middle third of the AR viewport (sx in [1/3, 2/3]).
        const farMinDist = AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters;
        let targetBeaconOpacity = 0;

        if (dist > farMinDist) {
          toEntity.subVectors(rec.basePos, camera.position).normalize();
          if (camForward.dot(toEntity) > 0.15) {
            projected.copy(rec.basePos).project(camera);
            const sx = (projected.x + 1) * 0.5;
            if (sx >= 1 / 3 && sx <= 2 / 3) {
              // Smooth edge feathering over 5% inside the middle third so the glow softly blooms in/out
              const leftFeather = Math.min(1, (sx - 1 / 3) / 0.05);
              const rightFeather = Math.min(1, (2 / 3 - sx) / 0.05);
              const edgeFactor = Math.min(leftFeather, rightFeather);
              targetBeaconOpacity = 0.82 * edgeFactor;
            }
          }
        }

        const fadeRate = Math.min(1, dt * 8);
        rec.farBeaconOpacity += (targetBeaconOpacity - rec.farBeaconOpacity) * fadeRate;

        const beaconMat = rec.bundle.farBeacon.material as THREE.MeshBasicMaterial;
        const labelMat = rec.bundle.farDistanceSprite.material as THREE.SpriteMaterial;
        const showFarGlow = rec.farBeaconOpacity > 0.02;

        rec.bundle.farBeacon.visible = showFarGlow;
        rec.bundle.farDistanceSprite.visible = showFarGlow;

        if (showFarGlow) {
          // Scale proportionally to distance so the soft veil & distance pill stay crisp at 100ft–1000ft+
          const scaledWidth = Math.max(2.6, dist * 0.13);
          rec.bundle.farBeacon.scale.set(scaledWidth, scaledWidth, 1);
          rec.bundle.farBeacon.position.y = scaledWidth * 0.65;
          // Cylindrical billboard: stays upright while facing the camera horizontally
          const yawToCam = Math.atan2(
            camera.position.x - rec.bundle.root.position.x,
            camera.position.z - rec.bundle.root.position.z
          );
          rec.bundle.farBeacon.rotation.set(0, yawToCam, 0);
          beaconMat.opacity = rec.farBeaconOpacity;

          // Size the distance pill directly from the camera's horizontal view frustum at `dist`
          // so it occupies ~28% of a mobile screen's width (~110 CSS px wide / ~44 CSS px tall)
          // regardless of whether the loot is 110 ft or 900 ft away!
          const vFovRad = (camera.fov * Math.PI) / 180;
          const visibleHeightAtDist = 2 * dist * Math.tan(vFovRad * 0.5);
          const visibleWidthAtDist = visibleHeightAtDist * Math.max(0.45, camera.aspect || 0.56);
          const labelW = Math.max(3.6, visibleWidthAtDist * 0.28);
          const labelH = labelW * (256 / 640);
          rec.bundle.farDistanceSprite.scale.set(labelW, labelH, 1);
          rec.bundle.farDistanceSprite.position.y = Math.max(scaledWidth * 0.52, labelH * 0.68);
          rec.bundle.updateFarDistanceText(formatDistanceFeet(dist));
          labelMat.opacity = Math.min(1, rec.farBeaconOpacity * 1.5);
        } else {
          beaconMat.opacity = 0;
          labelMat.opacity = 0;
        }

        rec.bundle.groundShadow.visible = anchor.phase === 'locked' && !isBeingSummoned;

        if (dist < nearestDist) {
          nearestDist = dist;
          nearestPinId = anchor.pinId;
          nearestWorldPos = rec.bundle.root.position;
        }

        // Walk-up auto-collect (< 0.25m)
        if (!isBeingSummoned && dist <= walkUpCollectMeters &&
            elapsedSec - (lastWalkUp.get(anchor.pinId) ?? -Infinity) > 5) {
          triggerCollect(anchor.pinId, 'walkup');
          continue;
        }

        // Focus hotspot evaluation (projected NDC -> normalized screen 0..1)
        if (dist <= effectiveFocusRange) {
          toEntity.subVectors(rec.basePos, camera.position).normalize();
          if (camForward.dot(toEntity) > 0.15) {
            projected.copy(rec.basePos).project(camera);
            const sx = (projected.x + 1) * 0.5;
            const sy = (1 - projected.y) * 0.5;
            if (
              sx >= focusHotspot.xMin &&
              sx <= focusHotspot.xMax &&
              sy >= focusHotspot.yMin &&
              sy <= focusHotspot.yMax
            ) {
              const centerOffset = Math.hypot(sx - 0.5, sy - 0.35);
              if (
                centerOffset < bestFocusCenterOffset - 0.03 ||
                (Math.abs(centerOffset - bestFocusCenterOffset) <= 0.03 && dist < bestFocusDist)
              ) {
                bestFocusId = anchor.pinId;
                bestFocusDist = dist;
                bestFocusCenterOffset = centerOffset;
              }
            }
          }
        }

        // Pulse focus halo ring facing the camera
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

      // Compute relative horizontal bearing to nearest loot for 3D compass needle
      if (nearestWorldPos) {
        const dx = nearestWorldPos.x - camera.position.x;
        const dz = nearestWorldPos.z - camera.position.z;
        const targetBearing = Math.atan2(dx, -dz) - cameraYawRad;
        // Keep the CSS angle continuous across +/-180 degrees.
        const gain = 1 - Math.exp(-AR_GAMEPLAY_CONFIG.tracking.compassSmoothingFactor * 10 * dt);
        smoothedBearingRad += shortestAngleDeltaRad(smoothedBearingRad, targetBearing) * gain;
      }

      // Push throttled telemetry (~10 Hz) to React HUD
      const nowMs = performance.now();
      if (nowMs - lastTelemetryPush >= 100) {
        lastTelemetryPush = nowMs;
        const activeAnchors = anchors.filter(
          (a) => !a.collected
        );
        const telemetryPayload: ARTelemetry = {
          provider: activeMode,
          status: waiting && status === 'tracking' ? 'initializing' : status,
          statusDetail: waiting || statusDetail,
          manualNorth: !simulated && !lastHeadingTime && !engine.isWalkCalibrated(),
          fps: currentFps,
          gpsFix,
          gpsStatus: sensors.getGpsStatus(),
          gpsError: sensors.getGpsError(),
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
        providerRef.current = provider;
        activeMode = mode;
        activeModeRef.current = mode;

        try {
          await provider.start({
            container,
            canvas,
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
      // 8thwall / webxr -> sensor-fusion -> simulator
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
      recenterRef.current = null;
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
