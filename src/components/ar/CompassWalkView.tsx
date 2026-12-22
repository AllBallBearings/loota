'use client';

/**
 * CompassWalkView — Zero-Camera, OLED-Friendly Battery Saver Travel Mode.
 * Shuts down the rear camera, 8th Wall WASM SLAM, and WebGL renderer while the player
 * walks long distances (e.g., 0.25+ miles) toward distant loot, keeping only lightweight
 * GPS + True-North compass guidance active until they tap "Wake AR Camera" (or arrive < 100 ft).
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { PinData } from '@/types/hunt';
import { Icons } from '@/components/Icons';
import { AR_GAMEPLAY_CONFIG, DESIGN_TOKENS } from '@/lib/ar/experienceConfig';
import {
  degreesToRadians,
  formatDistanceFeet,
  gpsDeltaToEastNorthMeters,
  normalizeCompassDeg,
  radiansToDegrees,
} from '@/lib/ar/geoMath';
import type { SensorHub } from '@/lib/ar/sensorHub';
import type { GpsFix, GpsStatus } from '@/lib/ar/types';

export interface CompassWalkViewProps {
  huntName: string;
  pins: PinData[];
  collectedPinIds: Set<string>;
  collectedCount: number;
  remainingCount: number;
  sensorHub: SensorHub;
  onWakeAR: () => void;
  onExit: () => void;
}

function bearingToCardinal(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(normalizeCompassDeg(deg) / 45) % 8];
}

export const CompassWalkView: React.FC<CompassWalkViewProps> = ({
  huntName,
  pins,
  collectedPinIds,
  collectedCount,
  remainingCount,
  sensorHub,
  onWakeAR,
  onExit,
}) => {
  const [gpsFix, setGpsFix] = useState<GpsFix | null>(() => sensorHub.getWeightedGpsFix());
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>(() => sensorHub.getGpsStatus());
  const [gpsError, setGpsError] = useState<string | null>(() => sensorHub.getGpsError());
  const [headingDeg, setHeadingDeg] = useState<number | null>(() =>
    sensorHub.getSmoothedHeadingDeg()
  );
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    const unsubGps = sensorHub.onGps((fix) => {
      setGpsFix(fix);
      setGpsStatus(sensorHub.getGpsStatus());
      setGpsError(sensorHub.getGpsError());
    });

    // Lightweight 250ms (~4 Hz) compass + GPS diagnostic refresh (no 60fps rAF loop)
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setHeadingDeg(sensorHub.getSmoothedHeadingDeg());
      setGpsStatus(sensorHub.getGpsStatus());
      setGpsError(sensorHub.getGpsError());
      const latest = sensorHub.getWeightedGpsFix();
      if (latest) setGpsFix(latest);
    }, 250);

    return () => {
      unsubGps();
      window.clearInterval(interval);
    };
  }, [sensorHub]);

  const activePins = useMemo(() => {
    return pins.filter((p) => {
      if (p.collectedByUserId || collectedPinIds.has(p.id)) return false;
      return p.lat != null && p.lng != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
    });
  }, [pins, collectedPinIds]);

  const pinVectors = useMemo(() => {
    if (!gpsFix) return [];
    return activePins.map((pin) => {
      const en = gpsDeltaToEastNorthMeters(gpsFix, {
        lat: Number(pin.lat),
        lng: Number(pin.lng),
      });
      const bearingDeg = normalizeCompassDeg(radiansToDegrees(Math.atan2(en.east, en.north)));
      return {
        pin,
        east: en.east,
        north: en.north,
        distance: en.distance,
        bearingDeg,
      };
    });
  }, [activePins, gpsFix]);

  const nearest = useMemo(() => {
    if (pinVectors.length === 0) return null;
    return pinVectors.reduce((best, cur) => (cur.distance < best.distance ? cur : best), pinVectors[0]);
  }, [pinVectors]);

  const arrivalThresholdMeters = AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters;
  const isLootNearby = Boolean(nearest && nearest.distance <= arrivalThresholdMeters);

  // Rotate arrow relative to live True-North heading (or North-up if compass unavailable)
  const arrowAngleDeg = nearest
    ? headingDeg !== null
      ? nearest.bearingDeg - headingDeg
      : nearest.bearingDeg
    : 0;

  const radarHeadingRad = degreesToRadians(headingDeg ?? 0);
  const cosH = Math.cos(radarHeadingRad);
  const sinH = Math.sin(radarHeadingRad);
  const northX = 50 - Math.sin(radarHeadingRad) * 41;
  const northY = 50 - Math.cos(radarHeadingRad) * 41;
  const radarMaxRange = Math.max(
    45,
    Math.min(1200, (nearest?.distance ?? 80) * 1.45)
  );

  const handleRetryGps = async () => {
    setRetrying(true);
    try {
      await sensorHub.requestFreshGpsFix(3500);
      setGpsFix(sensorHub.getWeightedGpsFix());
      setGpsStatus(sensorHub.getGpsStatus());
      setGpsError(sensorHub.getGpsError());
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="ar-walk-screen" data-testid="ar-compass-walk-view">
      {/* Top Bar */}
      <div className="ar-walk-top">
        <div className="ar-card ar-progress-pill" data-testid="ar-progress-card">
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: DESIGN_TOKENS.colors.goldSoft,
              border: `2px solid ${DESIGN_TOKENS.colors.ink}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: DESIGN_TOKENS.colors.goldText,
            }}
          >
            <Icons.Coin size={20} weight="fill" />
          </div>
          <div className="ar-progress-stat">
            <span className="ar-progress-stat__label">Looted</span>
            <span className="ar-progress-stat__val" data-testid="ar-collected-count">
              {collectedCount}
            </span>
          </div>
          <div className="ar-progress-divider" />
          <div className="ar-progress-stat">
            <span className="ar-progress-stat__label">Left</span>
            <span className="ar-progress-stat__val" data-testid="ar-remaining-count">
              {remainingCount}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            className="ar-pill-btn ar-pill-btn--live"
            style={{ cursor: 'default' }}
            data-testid="ar-walk-mode-badge"
          >
            <span className="ar-live-dot" />
            <span>Walk Saver</span>
          </span>
          <button
            type="button"
            className="ar-pill-btn"
            onClick={onExit}
            aria-label="Exit Hunt"
            title="Exit Hunt"
          >
            <Icons.Close size={15} weight="bold" />
          </button>
        </div>
      </div>

      {/* Main Low-Power OLED Compass Stage */}
      <div className="ar-walk-body">
        <div className="ar-walk-subtitle">
          <Icons.Lightning size={13} weight="fill" color={DESIGN_TOKENS.colors.meadowBright} />
          <span>Camera &amp; SLAM paused · Saving battery</span>
        </div>

        <h2 className="ar-walk-title">{huntName}</h2>

        {isLootNearby ? (
          <div className="ar-walk-arrival-banner" data-testid="ar-walk-arrival-banner">
            <Icons.Sparkle size={16} weight="fill" color={DESIGN_TOKENS.colors.gold} />
            <span>Loot within 100 ft! Wake AR Camera to spot &amp; collect.</span>
          </div>
        ) : null}

        {/* Large Heading-Up Trailhead Compass Arrow */}
        <div className="ar-walk-compass-ring">
          <svg
            viewBox="0 0 120 120"
            className="ar-walk-radar-svg"
            aria-label="Compass Walk Radar"
          >
            <circle cx="60" cy="60" r="54" fill="rgba(14, 38, 26, 0.9)" stroke="rgba(220,247,231,0.22)" strokeWidth="1.5" />
            <circle cx="60" cy="60" r="34" fill="none" stroke="rgba(220,247,231,0.16)" strokeDasharray="3 3" />
            <circle cx="60" cy="60" r="16" fill="none" stroke="rgba(220,247,231,0.14)" />

            {/* Rotating True North marker */}
            <circle
              cx={10 + northX}
              cy={10 + northY}
              r="7.5"
              fill="rgba(22,38,29,0.95)"
              stroke="rgba(255,253,248,0.75)"
              strokeWidth="1.2"
            />
            <text
              x={10 + northX}
              y={10 + northY + 3}
              textAnchor="middle"
              fontSize="8.5"
              fontWeight="900"
              fill={DESIGN_TOKENS.colors.blazeBright}
              fontFamily="var(--font-jetbrains-mono, monospace)"
            >
              N
            </text>

            {/* Remaining loot dots relative to live heading */}
            {pinVectors.map((v) => {
              const rightMeters = v.east * cosH - v.north * sinH;
              const fwdMeters = v.east * sinH + v.north * cosH;
              const horizDist = Math.hypot(rightMeters, fwdMeters);
              const clamp = horizDist > radarMaxRange ? radarMaxRange / horizDist : 1;
              const cx = 60 + ((rightMeters * clamp) / radarMaxRange) * 44;
              const cy = 60 - ((fwdMeters * clamp) / radarMaxRange) * 44;
              const isEpic = v.pin.objectType === 'giftCard';
              return (
                <circle
                  key={v.pin.id}
                  cx={cx}
                  cy={cy}
                  r={nearest?.pin.id === v.pin.id ? 5.5 : 4}
                  fill={isEpic ? DESIGN_TOKENS.colors.epicBright : DESIGN_TOKENS.colors.gold}
                  stroke={DESIGN_TOKENS.colors.ink}
                  strokeWidth="1.5"
                />
              );
            })}
          </svg>

          {/* Center rotating 3D Trailhead Arrow */}
          <svg
            viewBox="0 0 64 64"
            className="ar-walk-arrow"
            style={{ transform: `rotate(${arrowAngleDeg.toFixed(1)}deg)` }}
          >
            <polygon
              points="32,4 50,54 32,42"
              fill={DESIGN_TOKENS.colors.blaze}
              stroke={DESIGN_TOKENS.colors.ink}
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <polygon
              points="32,4 14,54 32,42"
              fill={DESIGN_TOKENS.colors.gold}
              stroke={DESIGN_TOKENS.colors.ink}
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        {/* Distance & Diagnostic Readout */}
        {nearest ? (
          <div className="ar-walk-readout" data-testid="ar-walk-distance">
            <div className="ar-walk-distance-val">{formatDistanceFeet(nearest.distance)}</div>
            <div className="ar-walk-distance-meta">
              {nearest.pin.objectType === 'giftCard' ? 'Epic Gift Card' : 'Gold Coin'} ·{' '}
              {bearingToCardinal(nearest.bearingDeg)} ({Math.round(nearest.bearingDeg)}°)
              {gpsFix ? ` · GPS ±${Math.round(gpsFix.accuracy)}m` : ''}
            </div>
          </div>
        ) : (
          <div className="ar-walk-readout">
            <div className="ar-walk-distance-meta" style={{ maxWidth: 300 }}>
              {gpsError ||
                (gpsStatus === 'coarse'
                  ? 'Approximate location only — turn on Precise Location in browser Settings.'
                  : 'Waiting for GPS signal…')}
            </div>
            <button
              type="button"
              className="ar-pill-btn ar-pill-btn--warn"
              style={{ marginTop: 10 }}
              onClick={() => void handleRetryGps()}
              disabled={retrying}
            >
              <Icons.Locate size={14} weight="bold" />
              <span>{retrying ? 'Refreshing GPS…' : 'Retry GPS Lock'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom Wake AR CTA */}
      <div className="ar-walk-footer">
        <button
          type="button"
          className={`ar-cta ${isLootNearby ? 'ar-cta--blaze' : 'ar-cta--gold'}`}
          onClick={onWakeAR}
          data-testid="ar-wake-camera-btn"
        >
          <Icons.Eye size={19} weight="bold" />
          <span>{isLootNearby ? 'Wake AR Camera · Collect Loot' : 'Wake AR Camera'}</span>
        </button>
      </div>
    </div>
  );
};
