'use client';

/**
 * Trailhead Arcade AR Overlay HUD.
 * Mirrors loota-mobile's AR HUD (Progress Card, 3D-tilted Compass, Screen-Edge Summon Glow,
 * Hold-to-Summon button, Debug Drawer) styled with the sunlit Trailhead Arcade design system.
 */

import React, { useState } from 'react';
import { Icons } from '@/components/Icons';
import { AR_GAMEPLAY_CONFIG, DESIGN_TOKENS, type CoinStyle } from '@/lib/ar/experienceConfig';
import { degreesToRadians, formatDistanceFeet } from '@/lib/ar/geoMath';
import type {
  ARPinAnchorState,
  ARTelemetry,
  ARTrackingMode,
  SimulatorInput,
} from '@/lib/ar/types';

interface TrailheadARHudProps {
  huntName: string;
  huntType?: 'geolocation' | 'proximity';
  collectedCount: number;
  remainingCount: number;
  bounceScore: boolean;
  telemetry: ARTelemetry | null;
  anchors: ARPinAnchorState[];
  activeMode: ARTrackingMode;
  coinStyle: CoinStyle;
  showHorizon: boolean;
  powerSaver?: boolean;
  isSummoning: boolean;
  muted: boolean;
  cameraFrozen?: boolean;
  cameraFrozenReason?: string | null;
  onSummonStart: () => void;
  onSummonEnd: () => void;
  onModeChange: (mode: ARTrackingMode) => void;
  onCoinStyleChange: (style: CoinStyle) => void;
  onToggleHorizon: () => void;
  onTogglePowerSaver?: () => void;
  onEnterWalkMode?: () => void;
  onToggleMute: () => void;
  onRecenter: () => void | Promise<void>;
  onReloadCamera?: () => void;
  onDismissCameraFrozen?: () => void;
  onNudgeYaw?: (deltaDeg: number) => void;
  onSetManualYawOffset?: (offsetDeg: number) => void;
  onResetManualYawOffset?: () => void;
  onExit: () => void;
  simulatorInputRef?: React.MutableRefObject<SimulatorInput>;
}

const PROVIDER_LABELS: Record<ARTrackingMode, string> = {
  '8thwall': '6DoF SLAM',
  webxr: 'WebXR 6DoF',
  'sensor-fusion': 'Gyro Fusion',
  simulator: '3D Simulator',
};

function formatSignedDegrees(deg: number): string {
  const rounded = Math.round(deg);
  if (rounded === 0) return '0°';
  return rounded > 0 ? `+${rounded}°` : `${rounded}°`;
}

export const TrailheadARHud: React.FC<TrailheadARHudProps> = ({
  huntName,
  huntType = 'geolocation',
  collectedCount,
  remainingCount,
  bounceScore,
  telemetry,
  anchors,
  activeMode,
  coinStyle,
  showHorizon,
  powerSaver = false,
  isSummoning,
  muted,
  cameraFrozen = false,
  cameraFrozenReason = null,
  onSummonStart,
  onSummonEnd,
  onModeChange,
  onCoinStyleChange,
  onToggleHorizon,
  onTogglePowerSaver,
  onEnterWalkMode,
  onToggleMute,
  onRecenter,
  onReloadCamera,
  onDismissCameraFrozen,
  onNudgeYaw,
  onSetManualYawOffset,
  onResetManualYawOffset,
  onExit,
  simulatorInputRef,
}) => {
  const [menuView, setMenuView] = useState<'closed' | 'main' | 'align' | 'tools'>('closed');
  const [realigning, setRealigning] = useState(false);
  const [radarOpen, setRadarOpen] = useState(true);

  const focusedAnchor = telemetry?.focusedPinId
    ? anchors.find((a) => a.pinId === telemetry.focusedPinId) ?? null
    : null;
  const isEpicFocus = focusedAnchor?.objectType === 'giftCard';
  const isFocused = Boolean(telemetry?.focusedPinId);

  const compassDeg = telemetry ? (telemetry.nearestBearingRad * 180) / Math.PI : 0;
  const ringCircumference = 2 * Math.PI * 58;
  const summonDashOffset =
    ringCircumference * (1 - (telemetry?.summonProgress ?? 0));

  const manualYawOffsetDeg = Math.round(telemetry?.manualYawOffsetDeg ?? 0);
  const hasManualOffset = Math.abs(manualYawOffsetDeg) >= 1;

  const setSimKey = (patch: Partial<SimulatorInput>) => {
    if (!simulatorInputRef) return;
    simulatorInputRef.current = {
      ...simulatorInputRef.current,
      ...patch,
    };
  };

  const handleSyncMap = async () => {
    if (realigning) return;
    setRealigning(true);
    try {
      await onRecenter();
    } finally {
      setRealigning(false);
    }
  };

  // Heading-up radar geometry (top of dish = camera look direction)
  const activeAnchors = anchors.filter((a) => !a.collected);
  const camYawRad = telemetry?.cameraSlamYawRad ?? 0;
  const cosCam = Math.cos(camYawRad);
  const sinCam = Math.sin(camYawRad);
  const maxPinDist = activeAnchors.reduce((acc, a) => {
    if (!telemetry) return acc;
    const d = Math.hypot(
      a.worldPos.x - telemetry.cameraPosition.x,
      a.worldPos.z - telemetry.cameraPosition.z
    );
    return Math.max(acc, d);
  }, 0);
  const radarMaxRange = Math.max(25, Math.min(140, maxPinDist * 1.15));

  const effectiveYawRad = degreesToRadians(telemetry?.yawOffsetDeg ?? 0);
  const northRight = -Math.sin(effectiveYawRad + camYawRad);
  const northFwd = Math.cos(effectiveYawRad + camYawRad);
  const northX = 50 + northRight * 39;
  const northY = 50 - northFwd * 39;

  return (
    <>
      {/* Pulsing screen-edge aura when loot is locked in the 5m summon hotspot */}
      {isFocused && (
        <div
          className={`ar-edge-glow ${isEpicFocus ? 'ar-edge-glow--epic' : ''}`}
          data-testid="ar-edge-glow"
        />
      )}

      {/* Center screen aiming hotspot brackets */}
      <div
        className={`ar-reticle ${
          isFocused
            ? 'ar-reticle--locked'
            : telemetry?.horizonFocus
              ? 'ar-reticle--horizon'
              : ''
        }`}
      >
        <span className="ar-reticle__corner ar-reticle__corner--tl" />
        <span className="ar-reticle__corner ar-reticle__corner--tr" />
        <span className="ar-reticle__corner ar-reticle__corner--bl" />
        <span className="ar-reticle__corner ar-reticle__corner--br" />
      </div>

      {/* Pocket Saver low-power OLED veil when phone is lowered toward ground */}
      {telemetry?.pocketSleeping && !cameraFrozen && (
        <div className="ar-pocket-veil" role="status" data-testid="ar-pocket-saver-veil">
          <div className="ar-pocket-veil__badge">
            <Icons.Lightning size={22} weight="fill" color={DESIGN_TOKENS.colors.meadowBright} />
            <strong>Pocket Saver Active</strong>
            <span>Raise your phone or tap anywhere to resume AR</span>
          </div>
        </div>
      )}

      {/* Main HUD Overlay */}
      <div id="loota-ar-hud-overlay" className="ar-hud">
        {telemetry && telemetry.status !== 'tracking' && !telemetry.pocketSleeping && (
          <div className="ar-tracking-hint ar-hud__interactive" role="status" data-testid="ar-tracking-hint">
            <div>{telemetry.statusDetail}</div>
            {activeMode === '8thwall' && (telemetry.lowLightLimitedSec ?? 0) >= 4 && (
              <div className="ar-tracking-hint__actions">
                <button
                  type="button"
                  className="ar-pill-btn ar-pill-btn--warn"
                  style={{ fontSize: 12, padding: '6px 10px' }}
                  onClick={() => onModeChange('sensor-fusion')}
                  data-testid="ar-lowlight-gyro-btn"
                >
                  <Icons.Lightbulb size={14} weight="fill" />
                  <span>Switch to Gyro (Low Light)</span>
                </button>
                {huntType === 'geolocation' && onEnterWalkMode && (
                  <button
                    type="button"
                    className="ar-pill-btn ar-pill-btn--live"
                    style={{ fontSize: 12, padding: '6px 10px' }}
                    onClick={onEnterWalkMode}
                    data-testid="ar-lowlight-walk-btn"
                  >
                    <Icons.Adventure size={14} weight="bold" />
                    <span>Walk Saver (Camera Off)</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {/* TOP ROW */}
        <div className="ar-hud-top">
          {/* Loot Progress Card (matches loota-mobile top-left card) */}
          <div
            className={`ar-card ar-progress-pill ar-hud__interactive ${
              bounceScore ? 'ar-progress-pill--bounce' : ''
            }`}
            data-testid="ar-progress-card"
          >
            <div className="ar-progress-icon">
              <Icons.Coin size={18} weight="fill" />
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

          {/* Right controls: single Menu button + Exit (plus GPS warning pill only when GPS is not yet locked) */}
          <div className="ar-status-stack ar-hud__interactive">
            <div className="ar-status-row">
              <button
                type="button"
                className={`ar-pill-btn ${
                  menuView !== 'closed'
                    ? 'ar-pill-btn--live'
                    : hasManualOffset
                      ? 'ar-pill-btn--warn'
                      : ''
                }`}
                onClick={() =>
                  setMenuView((cur) => (cur === 'closed' ? 'main' : 'closed'))
                }
                aria-label={menuView === 'closed' ? 'Open AR menu' : 'Close AR menu'}
                aria-expanded={menuView !== 'closed'}
                title="Settings, GPS Alignment & AR Tools"
                data-testid="ar-menu-btn"
              >
                <span
                  className={`ar-menu-dot ${
                    telemetry?.status !== 'tracking' ||
                    (huntType === 'geolocation' &&
                      activeMode !== 'simulator' &&
                      !telemetry?.gpsFix) ||
                    hasManualOffset
                      ? 'ar-menu-dot--warn'
                      : ''
                  }`}
                />
                <Icons.Menu size={15} weight="bold" />
                <span>{menuView === 'closed' ? 'Menu' : 'Close'}</span>
              </button>

              <button
                type="button"
                className="ar-pill-btn"
                onClick={onExit}
                aria-label="Exit AR"
                title="Exit AR"
              >
                <Icons.Close size={15} weight="bold" />
              </button>
            </div>

            {/* Only surface a top-right GPS pill on the live HUD when GPS is missing / blocked / coarse */}
            {menuView === 'closed' &&
              !telemetry?.gpsFix &&
              huntType === 'geolocation' &&
              activeMode !== 'simulator' && (
              <button
                type="button"
                onClick={() => void handleSyncMap()}
                disabled={realigning}
                style={{
                  fontSize: 10.5,
                  fontFamily: 'var(--font-jetbrains-mono, monospace)',
                  fontWeight: 800,
                  background:
                    telemetry?.gpsStatus === 'denied'
                      ? DESIGN_TOKENS.colors.dangerSoft
                      : DESIGN_TOKENS.colors.goldSoft,
                  color:
                    telemetry?.gpsStatus === 'denied'
                      ? DESIGN_TOKENS.colors.dangerDark
                      : DESIGN_TOKENS.colors.ink,
                  border: `1.5px solid ${DESIGN_TOKENS.colors.ink}`,
                  borderRadius: 999,
                  padding: '3px 9px',
                  cursor: 'pointer',
                }}
                data-testid="ar-gps-status-chip"
              >
                {telemetry?.gpsStatus === 'denied'
                  ? 'GPS Blocked · Tap to Enable'
                  : telemetry?.gpsStatus === 'coarse' && telemetry.coarseGpsAccuracyMeters
                    ? `Coarse GPS ±${telemetry.coarseGpsAccuracyMeters}m · Retry`
                    : realigning
                      ? 'Acquiring GPS…'
                      : 'Acquiring GPS · Tap to Retry'}
              </button>
            )}

            {/* Collapsible Heading-Up Mini Sonar Radar */}
            {radarOpen && telemetry && (
              <div className="ar-miniradar" aria-label="Mini Loot Sonar" data-testid="ar-miniradar">
                <div className="ar-miniradar__dish">
                  <svg viewBox="0 0 100 100" style={{ width: '100%', height: '100%' }}>
                    {/* Forward camera FOV cone */}
                    <path
                      d="M50,50 L26,12 A44,44 0 0,1 74,12 Z"
                      fill="rgba(220,247,231,0.12)"
                    />
                    {/* Concentric rings */}
                    <circle cx="50" cy="50" r="24" fill="none" stroke="rgba(220,247,231,0.22)" strokeDasharray="3 3" />
                    <circle cx="50" cy="50" r="44" fill="none" stroke="rgba(220,247,231,0.24)" />
                    <line x1="50" y1="4" x2="50" y2="96" stroke="rgba(220,247,231,0.16)" />
                    <line x1="4" y1="50" x2="96" y2="50" stroke="rgba(220,247,231,0.16)" />

                    {/* Rotating True North marker */}
                    <circle
                      cx={northX}
                      cy={northY}
                      r="6.5"
                      fill="rgba(22,38,29,0.82)"
                      stroke="rgba(255,253,248,0.75)"
                      strokeWidth="1.2"
                    />
                    <text
                      x={northX}
                      y={northY + 2.8}
                      textAnchor="middle"
                      fontSize="8"
                      fontWeight="900"
                      fill={DESIGN_TOKENS.colors.blazeBright}
                      fontFamily="var(--font-jetbrains-mono, monospace)"
                    >
                      N
                    </text>

                    {/* Heading-up pin dots relative to live camera look direction */}
                    {activeAnchors.map((a) => {
                      const dx = a.worldPos.x - telemetry.cameraPosition.x;
                      const dz = a.worldPos.z - telemetry.cameraPosition.z;
                      const rightMeters = dx * cosCam + dz * sinCam;
                      const fwdMeters = dx * sinCam - dz * cosCam;
                      const horizDist = Math.hypot(rightMeters, fwdMeters);
                      const clampScale = horizDist > radarMaxRange ? radarMaxRange / horizDist : 1;
                      const cx = 50 + ((rightMeters * clampScale) / radarMaxRange) * 40;
                      const cy = 50 - ((fwdMeters * clampScale) / radarMaxRange) * 40;
                      const fill =
                        a.objectType === 'giftCard'
                          ? DESIGN_TOKENS.colors.epicBright
                          : DESIGN_TOKENS.colors.gold;
                      return (
                        <circle
                          key={a.pinId}
                          data-pin-id={a.pinId}
                          cx={cx}
                          cy={cy}
                          r={a.pinId === telemetry.focusedPinId ? 5.5 : 4.2}
                          fill={fill}
                          stroke={DESIGN_TOKENS.colors.ink}
                          strokeWidth="1.5"
                        />
                      );
                    })}

                    {/* Center player beacon */}
                    <circle
                      cx="50"
                      cy="50"
                      r="4.8"
                      fill={DESIGN_TOKENS.colors.blaze}
                      stroke={DESIGN_TOKENS.colors.surface}
                      strokeWidth="2"
                    />
                  </svg>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* BOTTOM ROW — Clean gameplay compass or Hold-to-Summon (tucked away while Align calibration is open) */}
        {menuView !== 'align' && (
          <div className="ar-hud-bottom">
            {/* Bottom-Center: Hold-to-Summon (when focused) OR 3D-Tilted Compass */}
            <div className="ar-hud-center ar-hud__interactive">
              {isFocused ? (
                <div className="ar-summon-wrap">
                  <div className="ar-distance-badge" data-testid="ar-focus-badge">
                    <Icons.Target size={14} weight="fill" color={DESIGN_TOKENS.colors.blaze} />
                    <span>
                      {focusedAnchor?.objectType === 'giftCard' ? 'Epic Card' : 'Gold Coin'} ·{' '}
                      {telemetry?.focusedDistanceMeters !== null &&
                      telemetry?.focusedDistanceMeters !== undefined
                        ? formatDistanceFeet(telemetry.focusedDistanceMeters)
                        : 'Near'}
                    </span>
                  </div>

                  <button
                    type="button"
                    className={`ar-summon-btn ${isSummoning ? 'ar-summon-btn--active' : ''}`}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      onSummonStart();
                    }}
                    onPointerUp={onSummonEnd}
                    onPointerLeave={onSummonEnd}
                    onPointerCancel={onSummonEnd}
                    data-testid="ar-summon-button"
                  >
                    <svg className="ar-summon-btn__ring" viewBox="0 0 128 128">
                      <circle
                        cx="64"
                        cy="64"
                        r="58"
                        fill="none"
                        stroke="rgba(255,253,248,0.28)"
                        strokeWidth="6"
                      />
                      <circle
                        cx="64"
                        cy="64"
                        r="58"
                        fill="none"
                        stroke={DESIGN_TOKENS.colors.goldBright}
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeDasharray={ringCircumference}
                        strokeDashoffset={summonDashOffset}
                      />
                    </svg>
                    <Icons.Lightning size={26} weight="fill" />
                    <span className="ar-summon-btn__label">
                      {isSummoning
                        ? AR_GAMEPLAY_CONFIG.copy.summoningLabel
                        : AR_GAMEPLAY_CONFIG.copy.summonButtonLabel}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="ar-compass-wrap" data-testid="ar-compass">
                  {huntType === 'geolocation' &&
                  activeMode !== 'simulator' &&
                  !telemetry?.gpsFix &&
                  (telemetry?.gpsStatus === 'denied' ||
                    telemetry?.gpsStatus === 'coarse' ||
                    telemetry?.gpsStatus === 'timeout' ||
                    telemetry?.gpsStatus === 'unavailable') ? (
                    <button
                      type="button"
                      className="ar-distance-badge"
                      style={{
                        cursor: 'pointer',
                        background:
                          telemetry.gpsStatus === 'denied' || telemetry.gpsStatus === 'coarse'
                            ? DESIGN_TOKENS.colors.goldSoft
                            : DESIGN_TOKENS.colors.surface,
                      }}
                      onClick={() => void handleSyncMap()}
                      disabled={realigning}
                      data-testid="ar-enable-gps-btn"
                    >
                      <Icons.Locate size={14} weight="fill" color={DESIGN_TOKENS.colors.blaze} />
                      <span>
                        {realigning
                          ? 'Requesting Location…'
                          : telemetry.gpsStatus === 'denied'
                            ? 'Tap to Enable Location'
                            : telemetry.gpsStatus === 'coarse' && telemetry.coarseGpsAccuracyMeters
                              ? `Coarse GPS (±${telemetry.coarseGpsAccuracyMeters}m) · Retry`
                              : 'Weak Indoor GPS · Tap to Retry'}
                      </span>
                    </button>
                  ) : telemetry?.horizonFocus ? (
                    <div
                      className="ar-distance-badge"
                      style={{
                        background:
                          telemetry.horizonFocus.objectType === 'giftCard'
                            ? DESIGN_TOKENS.colors.epicSoft
                            : DESIGN_TOKENS.colors.goldSoft,
                      }}
                      data-testid="ar-horizon-focus-badge"
                    >
                      <Icons.Target
                        size={14}
                        weight="fill"
                        color={
                          telemetry.horizonFocus.objectType === 'giftCard'
                            ? DESIGN_TOKENS.colors.epic
                            : DESIGN_TOKENS.colors.blaze
                        }
                      />
                      <span>
                        {telemetry.horizonFocus.objectType === 'giftCard'
                          ? 'Epic Card'
                          : 'Gold Coin'}{' '}
                        · {formatDistanceFeet(telemetry.horizonFocus.distanceMeters)}
                        {telemetry.horizonFocus.clusterCount > 1
                          ? ` (+${telemetry.horizonFocus.clusterCount - 1} nearby)`
                          : ''}
                      </span>
                    </div>
                  ) : (
                    <div className="ar-distance-badge">
                      <Icons.Adventure size={14} weight="fill" color={DESIGN_TOKENS.colors.sky} />
                      <span>
                        {telemetry?.nearestDistanceMeters !== null &&
                        telemetry?.nearestDistanceMeters !== undefined
                          ? `${AR_GAMEPLAY_CONFIG.copy.nearestLootLabel}: ${formatDistanceFeet(
                              telemetry.nearestDistanceMeters
                            )}`
                          : huntType === 'geolocation' &&
                              activeMode !== 'simulator' &&
                              !telemetry?.gpsFix
                            ? 'Locking onto GPS…'
                            : 'Scanning for loot…'}
                      </span>
                    </div>
                  )}

                  <div className="ar-compass-3d-stage">
                    <div className="ar-compass-disc">
                      <svg
                        viewBox="0 0 64 64"
                        className="ar-compass-needle"
                        style={{ transform: `rotate(${compassDeg.toFixed(1)}deg)` }}
                      >
                        {/* Two-tone 3D Trailhead Arrow matching loota-mobile's Arrow3DShape */}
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
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

      {/* Simulator Virtual D-Pad Controls (when in Simulator mode and menu is closed) */}
      {activeMode === 'simulator' && simulatorInputRef && menuView === 'closed' && (
        <div className="ar-sim-controls" aria-label="Simulator Movement Controls">
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ lookYawDelta: -1.6 })}
            onPointerUp={() => setSimKey({ lookYawDelta: 0 })}
            onPointerLeave={() => setSimKey({ lookYawDelta: 0 })}
            title="Turn Left"
          >
            ↺
          </button>
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ moveForward: 1 })}
            onPointerUp={() => setSimKey({ moveForward: 0 })}
            onPointerLeave={() => setSimKey({ moveForward: 0 })}
            data-testid="sim-move-forward"
            title="Walk Forward (W)"
          >
            ↑
          </button>
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ lookYawDelta: 1.6 })}
            onPointerUp={() => setSimKey({ lookYawDelta: 0 })}
            onPointerLeave={() => setSimKey({ lookYawDelta: 0 })}
            title="Turn Right"
          >
            ↻
          </button>
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ moveRight: -1 })}
            onPointerUp={() => setSimKey({ moveRight: 0 })}
            onPointerLeave={() => setSimKey({ moveRight: 0 })}
            title="Strafe Left (A)"
          >
            ←
          </button>
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ moveForward: -1 })}
            onPointerUp={() => setSimKey({ moveForward: 0 })}
            onPointerLeave={() => setSimKey({ moveForward: 0 })}
            title="Walk Back (S)"
          >
            ↓
          </button>
          <button
            type="button"
            className="ar-sim-key"
            onPointerDown={() => setSimKey({ moveRight: 1 })}
            onPointerUp={() => setSimKey({ moveRight: 0 })}
            onPointerLeave={() => setSimKey({ moveRight: 0 })}
            title="Strafe Right (D)"
          >
            →
          </button>
        </div>
      )}

      {/* Subtle click-away backdrop when Main Menu or AR Tools submenu is open */}
      {(menuView === 'main' || menuView === 'tools') && (
        <div
          className="ar-menu-backdrop"
          onClick={() => setMenuView('closed')}
          aria-hidden="true"
        />
      )}

      {/* CONSOLIDATED MENU — Main View */}
      {menuView === 'main' && (
        <div
          className="ar-card ar-menu-panel"
          role="dialog"
          aria-label="AR Menu"
          data-testid="ar-menu-panel"
        >
          <div className="ar-menu-header">
            <div style={{ minWidth: 0 }}>
              <div className="ar-menu-title">Hunt Menu</div>
              <div className="ar-menu-sub">{huntName || 'Loota AR'}</div>
            </div>
            <button
              type="button"
              className="ar-pill-btn"
              style={{ padding: '4px 7px' }}
              onClick={() => setMenuView('closed')}
              aria-label="Close AR menu"
            >
              <Icons.Close size={14} weight="bold" />
            </button>
          </div>

          {/* Live tracking & GPS status summary */}
          <div className="ar-menu-status-row">
            <span
              className={`ar-pill-btn ${
                telemetry?.status === 'tracking' ? 'ar-pill-btn--live' : 'ar-pill-btn--warn'
              }`}
              style={{ cursor: 'default', padding: '3px 8px', fontSize: 10.5 }}
              data-testid="ar-provider-badge"
            >
              <span className="ar-live-dot" />
              <span>{PROVIDER_LABELS[activeMode]}</span>
            </span>

            {telemetry?.gpsFix && (
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'var(--font-jetbrains-mono, monospace)',
                  fontWeight: 800,
                  background: hasManualOffset
                    ? DESIGN_TOKENS.colors.goldSoft
                    : DESIGN_TOKENS.colors.surfaceAlt,
                  color: DESIGN_TOKENS.colors.ink,
                  border: `1.5px solid ${DESIGN_TOKENS.colors.ink}`,
                  borderRadius: 999,
                  padding: '3px 8px',
                }}
                data-testid="ar-gps-status-chip"
              >
                GPS ±{Math.round(telemetry.gpsFix.accuracy)}m ·{' '}
                {hasManualOffset
                  ? `Manual ${formatSignedDegrees(manualYawOffsetDeg)}`
                  : telemetry.walkCalibrated
                    ? 'North Locked'
                    : telemetry.manualNorth
                      ? 'Manual north'
                      : 'Compass'}
              </span>
            )}
          </div>

          {/* Primary Actions */}
          <div className="ar-menu-list">
            <button
              type="button"
              className={`ar-menu-item ${hasManualOffset ? 'ar-menu-item--warn' : ''}`}
              onClick={() => setMenuView('align')}
              data-testid="ar-recenter-btn"
            >
              <span className="ar-menu-item__left">
                <span className="ar-menu-item__icon">
                  <Icons.Locate size={16} weight="bold" color={DESIGN_TOKENS.colors.blaze} />
                </span>
                <span className="ar-menu-item__text">
                  <span className="ar-menu-item__label">Recalibrate GPS &amp; Alignment</span>
                  <span className="ar-menu-item__desc">
                    {hasManualOffset
                      ? `Manual offset ${formatSignedDegrees(manualYawOffsetDeg)} · tap to adjust`
                      : 'Re-sync with map or nudge compass heading'}
                  </span>
                </span>
              </span>
              <Icons.CaretRight size={16} weight="bold" />
            </button>

            {huntType === 'geolocation' && activeMode !== 'simulator' && onEnterWalkMode && (
              <button
                type="button"
                className={`ar-menu-item ${
                  telemetry?.nearestDistanceMeters != null &&
                  telemetry.nearestDistanceMeters >
                    AR_GAMEPLAY_CONFIG.tracking.farBeaconMinDistanceMeters
                    ? 'ar-menu-item--highlight'
                    : ''
                }`}
                onClick={() => {
                  setMenuView('closed');
                  onEnterWalkMode();
                }}
                data-testid="ar-walk-mode-btn"
              >
                <span className="ar-menu-item__left">
                  <span className="ar-menu-item__icon">
                    <Icons.Lightning size={16} weight="fill" color={DESIGN_TOKENS.colors.meadowDark} />
                  </span>
                  <span className="ar-menu-item__text">
                    <span className="ar-menu-item__label">Walk Saver (Camera Off)</span>
                    <span className="ar-menu-item__desc">
                      Low-power compass while walking to distant loot
                    </span>
                  </span>
                </span>
                <Icons.CaretRight size={16} weight="bold" />
              </button>
            )}

            {activeMode !== 'simulator' && onReloadCamera && (
              <button
                type="button"
                className="ar-menu-item"
                onClick={() => {
                  setMenuView('closed');
                  onReloadCamera();
                }}
                data-testid="ar-menu-reload-camera-btn"
              >
                <span className="ar-menu-item__left">
                  <span className="ar-menu-item__icon">
                    <Icons.Sync size={16} weight="bold" />
                  </span>
                  <span className="ar-menu-item__text">
                    <span className="ar-menu-item__label">Reload Camera</span>
                    <span className="ar-menu-item__desc">
                      Restart camera feed without losing loot
                    </span>
                  </span>
                </span>
              </button>
            )}
          </div>

          {/* Clear Quick Toggles (replaces mystery star icon & standalone radar button) */}
          <div className="ar-menu-toggles">
            <button
              type="button"
              className={`ar-pill-btn ${!muted ? 'ar-pill-btn--live' : ''}`}
              style={{ width: '100%', padding: '8px 10px' }}
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute audio' : 'Mute audio'}
              data-testid="ar-menu-mute-btn"
            >
              {muted ? <Icons.VolumeOff size={15} weight="bold" /> : <Icons.VolumeOn size={15} weight="bold" />}
              <span>{muted ? 'Sound: OFF' : 'Sound: ON'}</span>
            </button>

            <button
              type="button"
              className={`ar-pill-btn ${radarOpen ? 'ar-pill-btn--live' : ''}`}
              style={{ width: '100%', padding: '8px 10px' }}
              onClick={() => setRadarOpen((v) => !v)}
              aria-label="Toggle mini radar"
              data-testid="ar-menu-radar-btn"
            >
              <Icons.Proximity size={15} weight="duotone" />
              <span>{radarOpen ? 'Radar: ON' : 'Radar: OFF'}</span>
            </button>
          </div>

          <div className="ar-menu-divider" />

          {/* AR Tools & Debug Submenu Entry */}
          <button
            type="button"
            className="ar-menu-item"
            onClick={() => setMenuView('tools')}
            data-testid="ar-debug-toggle"
          >
            <span className="ar-menu-item__left">
              <span className="ar-menu-item__icon">
                <Icons.Sliders size={16} weight="bold" />
              </span>
              <span className="ar-menu-item__text">
                <span className="ar-menu-item__label">AR Tools &amp; Debug</span>
                <span className="ar-menu-item__desc">
                  Tracking mode, battery saver, telemetry &amp; style
                </span>
              </span>
            </span>
            <Icons.CaretRight size={16} weight="bold" />
          </button>
        </div>
      )}

      {/* SUBMENU 1: Recalibrate GPS & Alignment (docked at bottom so AR scene & radar stay visible live!) */}
      {menuView === 'align' && (
        <div
          className="ar-card ar-menu-panel ar-menu-panel--bottom"
          role="dialog"
          aria-label="Align AR with Map"
          data-testid="ar-align-panel"
        >
          <div className="ar-align-header">
            <div className="ar-menu-title-group">
              <button
                type="button"
                className="ar-pill-btn"
                style={{ padding: '4px 7px' }}
                onClick={() => setMenuView('main')}
                aria-label="Back to AR menu"
              >
                <Icons.Back size={13} weight="bold" />
              </button>
              <div>
                <div className="ar-align-title">
                  <Icons.Locate size={15} weight="bold" color={DESIGN_TOKENS.colors.blaze} />
                  <span>Align AR with Map</span>
                </div>
                <div className="ar-align-sub" data-testid="ar-gps-status-chip">
                  {telemetry?.gpsFix ? `GPS ±${Math.round(telemetry.gpsFix.accuracy)}m` : 'GPS ready'} ·{' '}
                  {hasManualOffset
                    ? `Manual ${formatSignedDegrees(manualYawOffsetDeg)}`
                    : telemetry?.walkCalibrated
                      ? 'North Locked'
                      : 'Compass'}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="ar-pill-btn"
              style={{ padding: '4px 7px' }}
              onClick={() => setMenuView('closed')}
              aria-label="Close alignment panel"
            >
              <Icons.Close size={13} weight="bold" />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="ar-cta ar-cta--blaze"
              style={{ padding: '9px 10px', fontSize: 12.5, flex: 1.4 }}
              disabled={realigning}
              onClick={() => void handleSyncMap()}
              data-testid="ar-realign-snap-btn"
            >
              <Icons.Locate size={15} weight="bold" />
              <span>{realigning ? 'Syncing GPS…' : 'Re-Sync GPS & Map'}</span>
            </button>

            <button
              type="button"
              className="ar-cta ar-cta--gold"
              style={{ padding: '9px 10px', fontSize: 12.5, flex: 1 }}
              onClick={() => onNudgeYaw?.(180)}
              data-testid="ar-align-flip-180"
            >
              <span>Flip 180°</span>
            </button>
          </div>

          <div className="ar-align-nudge-row">
            <button
              type="button"
              className="ar-align-nudge-btn"
              onClick={() => onNudgeYaw?.(-15)}
              data-testid="ar-align-nudge-left-15"
              title="Rotate AR objects 15° left"
            >
              ↶ 15°
            </button>
            <button
              type="button"
              className="ar-align-nudge-btn"
              onClick={() => onNudgeYaw?.(-5)}
              data-testid="ar-align-nudge-left-5"
              title="Rotate AR objects 5° left"
            >
              -5°
            </button>
            <button
              type="button"
              className="ar-align-nudge-btn"
              onClick={() => onResetManualYawOffset?.()}
              data-testid="ar-align-reset-yaw"
              title="Reset manual rotation offset to 0°"
            >
              0°
            </button>
            <button
              type="button"
              className="ar-align-nudge-btn"
              onClick={() => onNudgeYaw?.(5)}
              data-testid="ar-align-nudge-right-5"
              title="Rotate AR objects 5° right"
            >
              +5°
            </button>
            <button
              type="button"
              className="ar-align-nudge-btn"
              onClick={() => onNudgeYaw?.(15)}
              data-testid="ar-align-nudge-right-15"
              title="Rotate AR objects 15° right"
            >
              15° ↷
            </button>
          </div>

          <div className="ar-align-slider-row">
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={manualYawOffsetDeg}
              onChange={(e) => onSetManualYawOffset?.(Number(e.target.value))}
              className="ar-align-slider"
              aria-label="Rotate AR map alignment in degrees"
              data-testid="ar-align-yaw-slider"
            />
            <span className="ar-align-deg-readout" data-testid="ar-align-deg-readout">
              {formatSignedDegrees(manualYawOffsetDeg)}
            </span>
          </div>

          <div
            style={{
              marginTop: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <p
              style={{
                margin: 0,
                fontSize: 10.5,
                color: DESIGN_TOKENS.colors.ink3,
                lineHeight: 1.35,
              }}
            >
              Line up the radar &amp; loot without reloading the page.
            </p>
            {activeMode !== 'simulator' && onReloadCamera && (
              <button
                type="button"
                className="ar-pill-btn"
                style={{ padding: '4px 8px', fontSize: 10.5, flexShrink: 0 }}
                onClick={() => {
                  setMenuView('closed');
                  onReloadCamera();
                }}
                data-testid="ar-align-reload-camera-btn"
              >
                <Icons.Sync size={12} weight="bold" />
                <span>Reload Camera</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* SUBMENU 2: AR Tools & Debug */}
      {menuView === 'tools' && (
        <div
          className="ar-card ar-menu-panel"
          role="dialog"
          aria-label="AR Tools and Debug"
          data-testid="ar-debug-panel"
        >
          <div className="ar-menu-header">
            <div className="ar-menu-title-group">
              <button
                type="button"
                className="ar-pill-btn"
                style={{ padding: '4px 7px' }}
                onClick={() => setMenuView('main')}
                aria-label="Back to AR menu"
              >
                <Icons.Back size={13} weight="bold" />
              </button>
              <strong style={{ fontSize: 13.5 }}>AR Tools &amp; Debug</strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  fontFamily: 'var(--font-jetbrains-mono, monospace)',
                  fontSize: 11,
                  fontWeight: 800,
                  color: DESIGN_TOKENS.colors.meadowDark,
                }}
              >
                {telemetry?.fps ?? 0} FPS
              </span>
              <button
                type="button"
                className="ar-pill-btn"
                style={{ padding: '4px 7px' }}
                onClick={() => setMenuView('closed')}
                aria-label="Close AR tools"
              >
                <Icons.Close size={13} weight="bold" />
              </button>
            </div>
          </div>

          <div className="ar-debug-grid">
            <div className="ar-debug-chip">
              <strong>Engine</strong>
              {PROVIDER_LABELS[activeMode]}
            </div>
            <div className="ar-debug-chip">
              <strong>Locked Pins</strong>
              {telemetry?.lockedPinCount ?? 0} / {telemetry?.totalActivePins ?? 0}
            </div>
            <div className="ar-debug-chip">
              <strong>Compass / Yaw</strong>
              {telemetry?.headingDeg !== null && telemetry?.headingDeg !== undefined
                ? `${Math.round(telemetry.headingDeg)}°`
                : '—'}{' '}
              / {Math.round(telemetry?.yawOffsetDeg ?? 0)}°
            </div>
            <div className="ar-debug-chip">
              <strong>Focus Range</strong>
              {telemetry?.effectiveFocusRangeMeters.toFixed(1) ?? '5.0'}m
            </div>
          </div>

          <div style={{ marginTop: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 11, marginBottom: 4 }}>Tracking Provider</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {(['8thwall', 'webxr', 'sensor-fusion', 'simulator'] as ARTrackingMode[]).map(
                (m) => (
                  <button
                    key={m}
                    type="button"
                    className={`ar-pill-btn ${activeMode === m ? 'ar-pill-btn--live' : ''}`}
                    style={{ padding: '4px 8px', fontSize: 11 }}
                    onClick={() => onModeChange(m)}
                  >
                    {PROVIDER_LABELS[m]}
                  </button>
                )
              )}
            </div>
          </div>

          <div style={{ marginTop: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 11, marginBottom: 4 }}>Coin Style</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {(['classic', 'thickRim', 'detailed', 'beveled'] as CoinStyle[]).map((style) => (
                <button
                  key={style}
                  type="button"
                  className={`ar-pill-btn ${coinStyle === style ? 'ar-pill-btn--warn' : ''}`}
                  style={{ padding: '4px 8px', fontSize: 11 }}
                  onClick={() => onCoinStyleChange(style)}
                >
                  {style}
                </button>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 10, display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`ar-pill-btn ${showHorizon ? 'ar-pill-btn--live' : ''}`}
              style={{ flex: 1, fontSize: 11 }}
              onClick={onToggleHorizon}
            >
              Horizon Ring: {showHorizon ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              className="ar-pill-btn"
              style={{ flex: 1, fontSize: 11 }}
              onClick={() => void handleSyncMap()}
            >
              Re-Sync Map
            </button>
          </div>

          {onTogglePowerSaver && (
            <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`ar-pill-btn ${powerSaver ? 'ar-pill-btn--live' : ''}`}
                style={{ flex: 1, fontSize: 11 }}
                onClick={onTogglePowerSaver}
                data-testid="ar-power-saver-toggle"
              >
                <Icons.Lightning size={13} weight="fill" />
                <span>Battery Saver: {powerSaver ? 'ON (1x·30fps)' : 'AUTO'}</span>
              </button>
              {huntType === 'geolocation' && activeMode !== 'simulator' && onEnterWalkMode && (
                <button
                  type="button"
                  className="ar-pill-btn"
                  style={{ flex: 1, fontSize: 11 }}
                  onClick={() => {
                    setMenuView('closed');
                    onEnterWalkMode();
                  }}
                  data-testid="ar-tools-walk-mode-btn"
                >
                  <Icons.Adventure size={13} weight="bold" />
                  <span>Walk Saver</span>
                </button>
              )}
            </div>
          )}

          {activeMode !== 'simulator' && onReloadCamera && (
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="ar-cta ar-cta--gold"
                style={{ padding: '8px 10px', fontSize: 12 }}
                onClick={() => {
                  setMenuView('closed');
                  onReloadCamera();
                }}
                data-testid="ar-tools-reload-camera-btn"
              >
                <Icons.Sync size={15} weight="bold" />
                <span>Reload Frozen Camera</span>
              </button>
            </div>
          )}

          <p
            style={{
              margin: '10px 0 0',
              fontSize: 10,
              color: DESIGN_TOKENS.colors.ink3,
              lineHeight: 1.35,
            }}
          >
            6DoF Web SLAM powered by 8th Wall Engine Binary (Niantic Spatial, Inc.) with automatic
            Gyro Sensor Fusion &amp; 3D Simulator fallbacks.
          </p>
        </div>
      )}
      </div>

      {/* Front-and-center Camera Frozen Recovery Prompt (when screen returns from lock/off) */}
      {cameraFrozen && activeMode !== 'simulator' && onReloadCamera && (
        <div
          className="ar-camera-frozen-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Camera paused"
          data-testid="ar-camera-frozen-banner"
        >
          <div className="ar-card ar-camera-frozen-card">
            <div className="ar-camera-frozen-badge">
              <Icons.Sync size={28} weight="bold" />
            </div>
            <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 800 }}>
              Camera Feed Paused
            </h2>
            <p
              style={{
                margin: '0 0 16px',
                fontSize: 13.5,
                color: DESIGN_TOKENS.colors.ink2,
                lineHeight: 1.45,
              }}
            >
              {cameraFrozenReason ||
                'Your camera froze when the screen turned off. Reload the camera to jump right back in without losing your loot.'}
            </p>
            <button
              type="button"
              className="ar-cta ar-cta--blaze"
              onClick={onReloadCamera}
              data-testid="ar-reload-camera-btn"
            >
              <Icons.Sync size={18} weight="bold" />
              <span>Reload Camera</span>
            </button>
            {onDismissCameraFrozen && (
              <button
                type="button"
                className="ar-camera-frozen-dismiss"
                onClick={onDismissCameraFrozen}
                data-testid="ar-dismiss-frozen-btn"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};
