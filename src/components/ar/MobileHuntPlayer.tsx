'use client';

/**
 * MobileHuntPlayer — Complete Trailhead Arcade Mobile Web AR Hunt Experience.
 * Lifecycle parity with loota-mobile:
 *   1. Fast Trailhead Splash + silent GPS warmup
 *   2. Join Confirmation & Single-Tap Sensor/Audio Permission Sheet
 *   3. Full-Screen 6DoF AR Session (ARViewport + TrailheadARHud + 5s live multiplayer sync)
 *   4. Trailhead Victory Podium ("Everything's Looted!" / "Totally Looted!") + Winner Contact Card
 */

import { lootLabel } from '@/lib/cardBrands';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ClaimedPrize, HuntData } from '@/types/hunt';
import { PrizeRevealCard } from '@/components/PrizeRevealCard';
import { StartCountdown } from '@/components/StartCountdown';
import { HowToPlay } from '@/components/HowToPlay';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  isPinExhausted,
  pinCollectors,
  PRIZE_TIER_LABELS,
  remainingLabel,
  unavailablePinIds,
  withPinsHidden,
} from '@/lib/loot';
import { Icons } from '@/components/Icons';
import { LootaLogoMark } from '@/components/LootaLogo';
import { LootToken3D } from '@/components/LootToken3D';
import { ToastStack, type ToastItem } from '@/components/ToastStack';
import { ARViewport } from './ARViewport';
import { CompassWalkView } from './CompassWalkView';
import { TrailheadARHud } from './TrailheadARHud';
import { useARViewportLock } from './useARViewportLock';
import { useScreenWakeLock } from './useScreenWakeLock';
import { preloadXR8 } from '@/lib/ar/providers/eighthWallProvider';
import { LootaAudioManager } from '@/lib/ar/audioAndHaptics';
import { AR_GAMEPLAY_CONFIG, DESIGN_TOKENS, type CoinStyle } from '@/lib/ar/experienceConfig';
import {
  detectEnvironmentCapabilities,
  SensorHub,
  type EnvironmentCapabilities,
} from '@/lib/ar/sensorHub';
import type {
  ARAlignmentController,
  ARPinAnchorState,
  ARTelemetry,
  ARTrackingMode,
  SimulatorInput,
} from '@/lib/ar/types';
import {
  cleanPhoneDigits,
  collectPinAsWebPlayer,
  fetchMyPrizes,
  sendHeartbeat,
  formatUSPhone,
  getOrCreateWebPlayer,
  isValidUSPhone,
  joinHuntAsWebPlayer,
  syncWebPlayerWithBackend,
} from '@/lib/webIdentity';
import '@/styles/ar-player.css';

type PlayerStage = 'loading' | 'join' | 'lobby' | 'playing' | 'victory';

/** Camera tracking that has not worked once after this long is not going to. */
const CAMERA_TRACKING_GIVE_UP_SEC = 14;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface MobileHuntPlayerProps {
  huntId: string;
}

export const MobileHuntPlayer: React.FC<MobileHuntPlayerProps> = ({ huntId }) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedModeParam = searchParams.get('mode') as ARTrackingMode | null;

  const sensorHubRef = useRef<SensorHub | null>(null);
  if (!sensorHubRef.current) {
    sensorHubRef.current = new SensorHub();
  }
  const audioRef = useRef<LootaAudioManager | null>(null);
  if (!audioRef.current) {
    audioRef.current = new LootaAudioManager();
  }
  const alignmentRef = useRef<ARAlignmentController | null>(null);

  const simulatorInputRef = useRef<SimulatorInput>({
    moveForward: 0,
    moveRight: 0,
    lookYawDelta: 0,
    lookPitchDelta: 0,
    heightDelta: 0,
  });

  const [stage, setStage] = useState<PlayerStage>('loading');
  const [hunt, setHunt] = useState<HuntData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [envCaps, setEnvCaps] = useState<EnvironmentCapabilities | null>(null);

  // Player join form state
  const [playerUserId, setPlayerUserId] = useState<string | null>(null);
  const [playerName, setPlayerName] = useState('');
  const [playerPhone, setPlayerPhone] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Active AR state
  const [preferredMode, setPreferredMode] = useState<ARTrackingMode>('8thwall');
  const [resolvedMode, setResolvedMode] = useState<ARTrackingMode>('8thwall');
  const [coinStyle, setCoinStyle] = useState<CoinStyle>(
    AR_GAMEPLAY_CONFIG.coinStyle as CoinStyle
  );
  const [showHorizon, setShowHorizon] = useState(false);
  const [powerSaver, setPowerSaver] = useState(false);
  const [walkMode, setWalkMode] = useState(false);
  const [isSummoning, setIsSummoning] = useState(false);
  const [recenterNonce, setRecenterNonce] = useState(0);
  const [cameraRestartNonce, setCameraRestartNonce] = useState(0);
  const [cameraFrozen, setCameraFrozen] = useState(false);
  const [cameraFrozenReason, setCameraFrozenReason] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [bounceScore, setBounceScore] = useState(false);

  const [telemetry, setTelemetry] = useState<ARTelemetry | null>(null);
  const [anchors, setAnchors] = useState<ARPinAnchorState[]>([]);
  const [localCollectedIds, setLocalCollectedIds] = useState<Set<string>>(() => new Set());
  const [myCollectedCount, setMyCollectedCount] = useState(0);

  const [myPrizes, setMyPrizes] = useState<ClaimedPrize[]>([]);
  const [showHowTo, setShowHowTo] = useState(false);
  useEffect(() => {
    try {
      // `__lootaSkipHowTo` lets automated tests go straight to the join screen.
      const skip = (window as { __lootaSkipHowTo?: boolean }).__lootaSkipHowTo;
      if (!skip && !localStorage.getItem(`loota_howto_seen_${huntId}`)) {
        setShowHowTo(true);
      }
    } catch {
      setShowHowTo(true);
    }
  }, [huntId]);
  const closeHowTo = () => {
    setShowHowTo(false);
    try {
      localStorage.setItem(`loota_howto_seen_${huntId}`, '1');
    } catch {
      // Private browsing: it shows again next visit.
    }
  };
  const [revealed, setRevealed] = useState<ClaimedPrize | null>(null);
  const [focusedPinId, setFocusedPinId] = useState<string | null>(null);

  // Simulator movement is synthetic, so it never reports a real position.
  const currentLocation = useCallback((mode: ARTrackingMode) => {
    if (mode === 'simulator') return undefined;
    const fix = sensorHubRef.current?.getWeightedGpsFix();
    return fix ? { lat: fix.lat, lng: fix.lng, accuracyMeters: fix.accuracy } : undefined;
  }, []);

  useEffect(() => {
    if (!playerUserId || (stage !== 'join' && stage !== 'victory')) return;
    void fetchMyPrizes(huntId, playerUserId).then(setMyPrizes).catch(() => {});
  }, [huntId, playerUserId, stage]);

  useEffect(() => {
    if (stage !== 'playing' || !playerUserId) return;
    const beat = () => {
      const location = currentLocation(resolvedMode);
      if (location) void sendHeartbeat(huntId, playerUserId, location).catch(() => {});
    };
    const interval = window.setInterval(beat, 30000);
    return () => window.clearInterval(interval);
  }, [stage, huntId, playerUserId, resolvedMode, currentLocation]);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleCameraFrozenChange = useCallback((frozen: boolean, reason?: string) => {
    setCameraFrozen(frozen);
    setCameraFrozenReason(frozen ? reason ?? null : null);
  }, []);

  const handleReloadCamera = useCallback(() => {
    setCameraFrozen(false);
    setCameraFrozenReason(null);
    void audioRef.current?.unlock();
    void sensorHubRef.current?.requestFreshGpsFix(1500);
    setCameraRestartNonce((n) => n + 1);
    pushToast('Reloading AR camera…', 'info');
  }, [pushToast]);

  useARViewportLock(stage === 'playing');
  // A dimmed screen stops the camera, and with it the tracking that holds the loot in place.
  useScreenWakeLock(stage === 'playing' || stage === 'lobby');

  // The tracking engine is a large download, so fetch it while the player reads the join screen.
  const isPhone = Boolean(envCaps?.isMobile);
  useEffect(() => {
    if (stage !== 'join' || !isPhone || (requestedModeParam && requestedModeParam !== '8thwall')) return;
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (!connection?.saveData) preloadXR8();
  }, [stage, isPhone, requestedModeParam]);

  // Cleanup sensors & audio on unmount
  useEffect(() => {
    const hub = sensorHubRef.current;
    const audio = audioRef.current;
    return () => {
      hub?.dispose();
      audio?.dispose();
    };
  }, []);

  // Load environment capabilities + cached player identity
  useEffect(() => {
    const stored = getOrCreateWebPlayer();
    if (stored.userId) setPlayerUserId(stored.userId);
    if (stored.name) setPlayerName(stored.name);
    if (stored.phone) setPlayerPhone(formatUSPhone(stored.phone));

    void detectEnvironmentCapabilities().then((caps) => {
      setEnvCaps(caps);
      if (requestedModeParam) {
        setPreferredMode(requestedModeParam);
        setResolvedMode(requestedModeParam);
      } else if (!caps.isMobile) {
        setPreferredMode('simulator');
        setResolvedMode('simulator');
      } else {
        setPreferredMode('8thwall');
        setResolvedMode('8thwall');
      }
    });
  }, [requestedModeParam]);

  const fetchHuntState = useCallback(
    async (uid?: string | null) => {
      const effectiveUid = uid ?? playerUserId;
      const query = effectiveUid ? `?userId=${encodeURIComponent(effectiveUid)}` : '';
      const res = await fetch(`/api/client/hunts/${huntId}${query}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || data.error || 'Could not load hunt');
      }
      return data as HuntData;
    },
    [huntId, playerUserId]
  );

  // Initial hunt load + silent GPS warmup during join screen (runs once per huntId)
  useEffect(() => {
    let cancelled = false;
    const stored = getOrCreateWebPlayer();

    const init = async () => {
      try {
        const query = stored.userId
          ? `?userId=${encodeURIComponent(stored.userId)}`
          : '';
        const res = await fetch(`/api/client/hunts/${huntId}${query}`);
        const data = (await res.json()) as HuntData & { message?: string; error?: string };
        if (!res.ok) {
          throw new Error(data.message || data.error || 'Could not load hunt');
        }
        if (cancelled) return;
        setHunt(data);

        setLocalCollectedIds(unavailablePinIds(data, stored.userId));

        if (stored.userId) {
          setMyCollectedCount(
            data.pins.filter((p) => pinCollectors(p).some((c) => c.userId === stored.userId)).length
          );
        }

        const allCollected = data.pins.length > 0 && data.pins.every(isPinExhausted);
        setStage((current) => {
          if (current === 'playing') return current;
          return data.isCompleted || allCollected ? 'victory' : 'join';
        });
      } catch (err) {
        if (!cancelled) {
          setLoadError((err as Error).message || 'Unable to load hunt');
        }
      }
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, [huntId, requestedModeParam]);

  // Live multiplayer sync & completion polling while playing
  useEffect(() => {
    if (stage !== 'playing') return;

    let cancelled = false;
    let polling = false;
    const interval = window.setInterval(async () => {
      if (polling) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        polling = true;
        const fresh = await fetchHuntState();
        if (cancelled) return;
        setHunt(fresh);
        const serverCollected = unavailablePinIds(fresh, playerUserId);
        setLocalCollectedIds((prev) => {
          const merged = new Set(prev);
          serverCollected.forEach((id) => merged.add(id));
          return merged;
        });

        const allCollected = fresh.pins.length > 0 && fresh.pins.every(isPinExhausted);
        if (fresh.isCompleted || allCollected) {
          audioRef.current?.playVictoryFanfare();
          setStage('victory');
        }
      } catch {
        // Non-fatal transient poll error
      } finally {
        polling = false;
      }
    }, AR_GAMEPLAY_CONFIG.gameplay.completionPollIntervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [stage, fetchHuntState, playerUserId]);

  // Waiting to start: poll until the host or the clock starts the hunt.
  const awaitingStart = Boolean(hunt?.awaitingStart);
  useEffect(() => {
    if (stage !== 'lobby' && !(stage === 'join' && awaitingStart)) return;
    let cancelled = false;
    const check = async () => {
      try {
        const fresh = await fetchHuntState();
        if (cancelled) return;
        setHunt(fresh);
        if (fresh.awaitingStart || stage !== 'lobby') return;
        setLocalCollectedIds(unavailablePinIds(fresh, playerUserId));
        setStage(fresh.isCompleted ? 'victory' : 'playing');
        pushToast('Looting has commenced!', 'ok');
      } catch {
        // Non-fatal transient poll error
      }
    };
    const interval = window.setInterval(check, AR_GAMEPLAY_CONFIG.gameplay.completionPollIntervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [stage, awaitingStart, fetchHuntState, playerUserId, pushToast]);

  // Spacebar support for Hold-to-Summon in Desktop Simulator
  useEffect(() => {
    if (stage !== 'playing') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setIsSummoning(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        setIsSummoning(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [stage]);

  const handleEnterHunt = async (launchMode: ARTrackingMode) => {
    if (!hunt) return;
    setJoinError(null);

    const cleanedDigits = cleanPhoneDigits(playerPhone);
    if (!isValidUSPhone(cleanedDigits)) {
      setJoinError('Please enter a valid 10-digit phone number so the host can send your prize if you win.');
      return;
    }

    setJoining(true);
    try {
      // 1. Unlock Web Audio + trigger Geolocation & iOS Safari Motion/Orientation permissions
      // SYNCHRONOUSLY in the same user-tap turn before any await!
      void audioRef.current?.unlock();
      if (launchMode !== 'simulator') {
        await sensorHubRef.current?.requestPermissions();
      }

      // 2. Register or sync web player identity in backend
      const player = await syncWebPlayerWithBackend({
        name: playerName.trim() || 'Hunter',
        phone: cleanedDigits,
      });
      setPlayerUserId(player.userId);

      // 3. Join hunt via server-side proxy
      if (player.userId) {
        await joinHuntAsWebPlayer({
          huntId: hunt.id,
          userId: player.userId,
          phone: cleanedDigits,
          location: currentLocation(launchMode),
        });
      }

      // Refresh hunt with userId context
      const freshHunt = await fetchHuntState(player.userId);
      setHunt(freshHunt);
      setLocalCollectedIds(unavailablePinIds(freshHunt, player.userId));
      if (freshHunt.isCompleted || (freshHunt.pins.length && freshHunt.pins.every(isPinExhausted))) {
        setStage('victory');
        return;
      }

      setPreferredMode(launchMode);
      setResolvedMode(launchMode);
      if (freshHunt.awaitingStart) {
        // Permissions were granted on this tap; wait here until the loot is revealed.
        setStage('lobby');
        return;
      }
      setStage('playing');
      pushToast(
        launchMode === 'simulator'
          ? window.matchMedia('(pointer: coarse)').matches
            ? 'Use the arrows to walk and drag to look around.'
            : 'Walk with W A S D, drag to look, and hold Space to summon.'
          : 'Follow the arrow to the nearest loot.',
        'ok'
      );
    } catch (err) {
      setJoinError((err as Error).message || 'Could not join hunt. Please try again.');
    } finally {
      setJoining(false);
    }
  };

  const handlePinCollected = useCallback(
    async (pinId: string, method: 'walkup' | 'summon') => {
      if (!hunt || !playerUserId) return;

      audioRef.current?.playCollectSound();
      setIsSummoning(false);
      setBounceScore(true);
      setTimeout(() => setBounceScore(false), 320);

      setLocalCollectedIds((prev) => {
        const next = new Set(prev);
        next.add(pinId);
        return next;
      });

      const pin = hunt.pins.find((p) => p.id === pinId);
      const itemLabel = lootLabel(pin);

      let confirmed = false;
      try {
        const result = await collectPinAsWebPlayer({
          huntId: hunt.id,
          pinId,
          userId: playerUserId,
          location: currentLocation(resolvedMode),
        });

        confirmed = true;
        if (result.claimedPrize) {
          const prize = result.claimedPrize;
          setRevealed(prize);
          setMyPrizes((prev) => [...prev.filter((p) => p.id !== prize.id), prize]);
        }
        if (result.refusal) {
          confirmed = false;
          setLocalCollectedIds((prev) => {
            const next = new Set(prev);
            next.delete(pinId);
            return next;
          });
          pushToast(result.refusal, 'info');
          return;
        }
        if (result.alreadyCollected) {
          pushToast(`Someone just grabbed that ${itemLabel}!`, 'info');
        } else {
          setMyCollectedCount((c) => c + 1);
          pushToast(
            `${method === 'summon' ? 'Summoned' : 'Claimed'} +1 ${itemLabel}!`,
            'ok'
          );
        }

        // Refresh hunt state so leaderboard / winner contact info are immediately current
        const updated = await fetchHuntState(playerUserId);
        setHunt(updated);
        setLocalCollectedIds(unavailablePinIds(updated, playerUserId));

        const allDone =
          result.huntCompleted ||
          updated.isCompleted ||
          (updated.pins.length > 0 && updated.pins.every(isPinExhausted));

        if (allDone) {
          audioRef.current?.playVictoryFanfare();
          setStage('victory');
        }
      } catch (err) {
        console.error('[MobileHuntPlayer] Collect failed:', err);
        if (confirmed) {
          pushToast('Loot saved. Waiting for the leaderboard to refresh.', 'info');
        } else {
          setLocalCollectedIds((prev) => {
            const next = new Set(prev);
            next.delete(pinId);
            return next;
          });
          pushToast('Could not save loot. Try collecting it again.', 'danger');
        }
      }
    },
    [hunt, playerUserId, fetchHuntState, pushToast, currentLocation, resolvedMode]
  );

  const cameraTrackedRef = useRef(false);
  const handleTelemetry = useCallback(
    (t: ARTelemetry, nextAnchors: ARPinAnchorState[]) => {
      setTelemetry(t);
      setAnchors(nextAnchors);
      if (t.provider !== '8thwall' || cameraTrackedRef.current) return;
      if (t.status === 'tracking') {
        cameraTrackedRef.current = true;
      } else if ((t.lowLightLimitedSec ?? 0) >= CAMERA_TRACKING_GIVE_UP_SEC) {
        cameraTrackedRef.current = true; // Switch once; the player can still switch back.
        setPreferredMode('sensor-fusion');
        setResolvedMode('sensor-fusion');
        pushToast('The camera can’t track here, so motion sensors are placing the loot.', 'info');
      }
    },
    [pushToast]
  );

  const handleFocusChange = useCallback((pinId: string | null) => {
    setFocusedPinId(pinId);
    if (pinId) {
      audioRef.current?.playFocusTick();
    } else {
      setIsSummoning(false);
    }
  }, []);

  const handleProviderResolved = useCallback(
    (mode: ARTrackingMode, fallbackReason?: string) => {
      setResolvedMode(mode);
      if (fallbackReason) {
        pushToast(fallbackReason, 'info');
      }
    },
    [pushToast]
  );

  const remainingCount = useMemo(() => {
    if (!hunt) return 0;
    return hunt.pins.filter((p) => !localCollectedIds.has(p.id)).length;
  }, [hunt, localCollectedIds]);

  const arHunt = useMemo(
    () => (hunt ? withPinsHidden(hunt, localCollectedIds, playerUserId ?? 'taken') : null),
    [hunt, localCollectedIds, playerUserId]
  );

  const totalCollectedCount = useMemo(() => {
    if (!hunt) return 0;
    return hunt.pins.length - remainingCount;
  }, [hunt, remainingCount]);

  // Sorted leaderboard for Victory Podium
  const leaderboard = useMemo(() => {
    if (!hunt) return [];
    // Mirrors the server's ranking: most coins (all loot if there are none), first to get there.
    const coins = hunt.pins.filter((p) => (p.objectType ?? 'coin') === 'coin');
    const map = new Map<string, { id: string; name: string; count: number; last: string }>();
    for (const collector of (coins.length ? coins : hunt.pins).flatMap(pinCollectors)) {
      const { userId: uid, collectedAt } = collector;
      const name = collector.name || (uid === playerUserId ? playerName || 'You' : 'Hunter');
      const existing = map.get(uid);
      if (existing) {
        existing.count += 1;
        if (String(collectedAt) > existing.last) existing.last = String(collectedAt);
      } else map.set(uid, { id: uid, name, count: 1, last: String(collectedAt) });
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.last.localeCompare(b.last));
  }, [hunt, playerUserId, playerName]);

  const isCurrentUserWinner = Boolean(
    hunt && playerUserId && (hunt.winnerId ?? leaderboard[0]?.id) === playerUserId
  );

  // ---------------- STAGE 0: ERROR / LOADING SPLASH ----------------
  if (loadError) {
    return (
      <div className="ar-overlay-screen">
        <div className="ar-sheet ar-sheet--center">
          <Icons.Warning size={40} weight="fill" color={DESIGN_TOKENS.colors.danger} />
          <h1 className="player-title">This hunt won&apos;t open</h1>
          <p className="player-text">{loadError}</p>
          <button type="button" className="ar-cta ar-cta--blaze" onClick={() => window.location.reload()}>
            Try again
          </button>
          <Link href={`/hunt/${huntId}`} className="ar-cta ar-cta--subtle">
            See hunt page
          </Link>
        </div>
      </div>
    );
  }

  if (stage === 'loading' || !hunt) {
    return (
      <div className="ar-overlay-screen" data-testid="ar-splash">
        <div className="ar-sheet ar-sheet--center">
          <LootToken3D type="coin" size="md" />
          <h1 className="player-title">Opening the hunt…</h1>
        </div>
      </div>
    );
  }

  // ---------------- STAGE 1: JOIN CONFIRMATION & PERMISSION PRIMER ----------------
  if (stage === 'join') {
    const coinCount = hunt.pins.filter((p) => p.objectType !== 'giftCard').length;
    const cardCount = hunt.pins.filter((p) => p.objectType === 'giftCard').length;

    return (
      <div className="ar-overlay-screen" data-testid="ar-join-screen">
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
        {showHowTo && <HowToPlay hunt={hunt} onClose={closeHowTo} />}
        <div className="ar-sheet">
          <header className="player-head">
            <LootaLogoMark size={42} />
            <div className="player-head__text">
              <span className="player-kicker">
                {hunt.creator?.name ? `${hunt.creator.name} invited you` : 'You’re invited'}
              </span>
              <h1 className="player-title">{hunt.name || 'Loota Treasure Hunt'}</h1>
            </div>
            <Link href={`/hunt/${hunt.id}`} className="ar-pill-btn player-icon-btn" aria-label="See hunt page">
              <Icons.Back size={18} />
            </Link>
          </header>

          {envCaps?.inAppBrowserName && (
            <p className="player-tip player-tip--warn">
              You opened this inside {envCaps.inAppBrowserName}, which can block AR. Tap its menu and choose{' '}
              <strong>Open in Safari / Chrome</strong>.
            </p>
          )}

          {/* Chrome on iPhone has its own Location Services and Precise Location switches. */}
          {envCaps?.isIOSChrome && !envCaps?.inAppBrowserName && (
            <p className="player-tip" data-testid="ar-ios-chrome-tip">
              On an iPhone, <strong>Safari</strong> finds loot most reliably. To stay in Chrome, turn on{' '}
              <strong>Settings → Privacy &amp; Security → Location Services → Chrome → Precise Location</strong>.
            </p>
          )}

          {envCaps && !envCaps.isMobile && (
            <p className="player-tip">
              AR needs a phone. <Link href={`/hunt/${hunt.id}`}>Get the QR code</Link> to open this hunt on yours, or try
              the 3D preview under Options.
            </p>
          )}

          <div className="player-chips">
            {coinCount > 0 && (
              <span className="player-chip player-chip--coin">
                <Icons.Coin size={16} weight="fill" />
                {count(coinCount, 'Gold Coin')}
              </span>
            )}
            {cardCount > 0 && (
              <span className="player-chip player-chip--epic">
                <Icons.Gift size={16} weight="fill" />
                {count(cardCount, 'Gift Card')}
              </span>
            )}
            <span className="player-chip" data-testid="ar-prize-tier">
              {PRIZE_TIER_LABELS[hunt.prizeTier ?? 'FOR_FUN']}
            </span>
          </div>

          {hunt.awaitingStart && (
            <p className="player-tip player-tip--warn">
              <StartCountdown startsAt={hunt.startsAt} startsInMs={hunt.startsInMs} /> Join now to be ready.
            </p>
          )}

          {hunt.hostNote && (
            <div className="player-note" data-testid="ar-host-note">
              <strong>{hunt.creator?.name || 'Your host'} says</strong>
              <p>{hunt.hostNote}</p>
            </div>
          )}

          {myPrizes.length > 0 && (
            <div className="player-stack">
              {myPrizes.map((prize) => (
                <PrizeRevealCard key={prize.id} prize={prize} />
              ))}
            </div>
          )}

          <label className="player-field">
            <span>Your name</span>
            <input
              type="text"
              className="ar-input"
              autoComplete="nickname"
              placeholder="Shown on the leaderboard"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              data-testid="ar-join-name"
            />
          </label>

          <label className="player-field">
            <span>Mobile phone</span>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              className="ar-input"
              placeholder="(555) 123-4567"
              aria-describedby="player-phone-why"
              value={playerPhone}
              onChange={(e) => setPlayerPhone(formatUSPhone(e.target.value))}
              data-testid="ar-join-phone"
            />
            <small id="player-phone-why">{AR_GAMEPLAY_CONFIG.copy.prizeDisclaimer}</small>
          </label>

          <div className="player-go">
            {joinError && (
              <p className="player-tip player-tip--error" role="alert" data-testid="ar-join-error">
                {joinError}
              </p>
            )}
            <p className="player-go__allow">
              Tap <strong>Allow</strong> when your phone asks for location, camera and motion.
            </p>
            <button
              type="button"
              className="ar-cta ar-cta--blaze ar-cta--xl"
              disabled={joining}
              onClick={() => handleEnterHunt(requestedModeParam ?? '8thwall')}
              data-testid="ar-join-live-btn"
            >
              <Icons.Lightning size={28} weight="fill" />
              <span>{joining ? 'Getting ready…' : hunt.awaitingStart ? 'Join the hunt' : 'Play in AR'}</span>
            </button>

            <details className="player-options">
              <summary data-testid="ar-options">Options</summary>
              <div className="player-options__body">
                <button type="button" className="ar-cta ar-cta--subtle" onClick={() => setShowHowTo(true)}>
                  How to play
                </button>
                <ThemeToggle className="ar-cta ar-cta--subtle" />
                <button
                  type="button"
                  className="ar-cta ar-cta--subtle"
                  disabled={joining}
                  onClick={() => handleEnterHunt('simulator')}
                  data-testid="ar-join-sim-btn"
                >
                  <Icons.Adventure size={17} weight="bold" />
                  <span>Try the 3D preview (no camera)</span>
                </button>
              </div>
            </details>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'lobby') {
    return (
      <div className="ar-overlay-screen" data-testid="ar-lobby">
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
        <div className="ar-sheet ar-sheet--center">
          <LootToken3D type="coin" size="md" />
          <div>
            <span className="player-kicker">{hunt.name || 'Loota Treasure Hunt'}</span>
            <h1 className="player-title player-title--xl">You&apos;re in!</h1>
          </div>
          <p className="player-countdown">
            <StartCountdown startsAt={hunt.startsAt} startsInMs={hunt.startsInMs} />
          </p>

          <section className="player-crew">
            <strong>{count(hunt.participants.length, 'hunter')} ready</strong>
            <div className="player-chips">
              {hunt.participants.slice(0, 12).map((p) => (
                <span key={p.userId} className={`player-chip ${p.userId === playerUserId ? 'player-chip--coin' : ''}`}>
                  {p.userId === playerUserId ? 'You' : p.user?.name || 'Hunter'}
                </span>
              ))}
              {hunt.participants.length > 12 && (
                <span className="player-chip">+{hunt.participants.length - 12} more</span>
              )}
            </div>
          </section>

          {hunt.hostNote && (
            <div className="player-note">
              <strong>{hunt.creator?.name || 'Your host'} says</strong>
              <p>{hunt.hostNote}</p>
            </div>
          )}

          <p className="player-text">
            Keep this page open and the hunt starts by itself. Turn your sound on, and watch where you walk.
          </p>
          <Link href={`/hunt/${hunt.id}`} className="ar-cta ar-cta--subtle">
            See hunt page
          </Link>
        </div>
      </div>
    );
  }

  // ---------------- STAGE 3: VICTORY PODIUM ----------------
  if (stage === 'victory') {
    const winnerName = hunt.winner?.name || leaderboard[0]?.name;
    const huntName = hunt.name || 'this hunt';
    const scoredByCoins = hunt.pins.some((p) => (p.objectType ?? 'coin') === 'coin');

    return (
      <div className="ar-overlay-screen" data-testid="ar-victory-screen">
        <div className="ar-sheet ar-sheet--center ar-sheet--victory">
          <span className={`player-trophy ${isCurrentUserWinner ? 'player-trophy--won' : ''}`}>
            <Icons.Trophy size={42} weight="fill" color={DESIGN_TOKENS.colors.ink} />
          </span>
          <div>
            <h1 className="player-title player-title--xl">
              {isCurrentUserWinner
                ? 'You won!'
                : hunt.isCompleted
                  ? AR_GAMEPLAY_CONFIG.copy.totallyLootedTitle
                  : AR_GAMEPLAY_CONFIG.copy.everythingsLootedTitle}
            </h1>
            <p className="player-text">
              {isCurrentUserWinner
                ? `Nobody beat you in ${huntName}.`
                : winnerName
                  ? `${winnerName} won ${huntName}.`
                  : `${huntName} is over. Nobody collected any loot.`}
            </p>
          </div>

          {leaderboard.length > 0 && (
            <ol className="player-board" aria-label="Final standings">
              {leaderboard.map((entry, idx) => (
                <li key={entry.id} className={entry.id === playerUserId ? 'player-board__me' : undefined}>
                  <span className="player-board__rank">
                    {idx === 0 ? <Icons.Crown size={20} weight="fill" /> : idx + 1}
                  </span>
                  <span className="player-board__name">
                    {entry.name} {entry.id === playerUserId ? '(You)' : ''}
                  </span>
                  <span className="player-board__score">
                    {scoredByCoins ? count(entry.count, 'coin') : count(entry.count, 'find')}
                  </span>
                </li>
              ))}
            </ol>
          )}

          {myPrizes.length > 0 && (
            <div className="player-stack">
              {myPrizes.map((prize) => (
                <PrizeRevealCard key={prize.id} prize={prize} />
              ))}
            </div>
          )}

          {/* Winner Contact Card (shown only when authorized by backend) */}
          {isCurrentUserWinner && hunt.creatorContact && (
            <div className="player-note player-note--win" data-testid="ar-winner-contact">
              <strong>Get your prize from {hunt.creator?.name || 'the host'}</strong>
              <p>Send a message to arrange it.</p>
              <div className="player-chips">
                {hunt.creatorContact.phone && (
                  <>
                    <a
                      href={`sms:${hunt.creatorContact.phone}`}
                      className="ar-pill-btn ar-pill-btn--live player-icon-btn"
                    >
                      <Icons.Phone size={14} weight="fill" />
                      <span>Text Host</span>
                    </a>
                    <a
                      href={`tel:${hunt.creatorContact.phone}`}
                      className="ar-pill-btn player-icon-btn"
                    >
                      <Icons.Phone size={14} />
                      <span>Call</span>
                    </a>
                  </>
                )}
                {hunt.creatorContact.email && (
                  <a
                    href={`mailto:${hunt.creatorContact.email}?subject=${encodeURIComponent(
                      `Loota Winner — ${hunt.name || hunt.id}`
                    )}`}
                    className="ar-pill-btn player-icon-btn"
                  >
                    <Icons.Email size={14} />
                    <span>Email Host</span>
                  </a>
                )}
              </div>
            </div>
          )}

          <Link href={`/hunt/${hunt.id}`} className="ar-cta ar-cta--blaze">
            See hunt page
          </Link>
          <Link href="/" className="ar-cta ar-cta--subtle">
            Host your own hunt
          </Link>
        </div>
      </div>
    );
  }

  // ---------------- STAGE 2: ACTIVE AR SESSION (OR CAMERA-OFF WALK SAVER) ----------------
  if (walkMode && hunt.type === 'geolocation') {
    return (
      <div className="ar-stage" data-testid="ar-active-stage">
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
        <CompassWalkView
          huntName={hunt.name || 'Loota Hunt'}
          pins={hunt.pins}
          collectedPinIds={localCollectedIds}
          collectedCount={Math.max(myCollectedCount, totalCollectedCount)}
          remainingCount={remainingCount}
          sensorHub={sensorHubRef.current!}
          onWakeAR={() => {
            setWalkMode(false);
            setCameraFrozen(false);
            setCameraFrozenReason(null);
            void audioRef.current?.unlock();
            pushToast('Waking AR camera…', 'info');
          }}
          onExit={() => router.push(`/hunt/${hunt.id}`)}
        />
      </div>
    );
  }

  return (
    <div className="ar-stage" data-testid="ar-active-stage">
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {showHowTo && <HowToPlay hunt={hunt} onClose={closeHowTo} playing />}

      {revealed && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Prize unlocked"
          className="player-prize"
        >
          <div className="player-stack">
            <h2 className="player-title player-title--xl">You found a prize!</h2>
            <PrizeRevealCard prize={revealed} />
            <button type="button" className="ar-cta ar-cta--blaze" onClick={() => setRevealed(null)}>
              Keep hunting
            </button>
          </div>
        </div>
      )}

      {(() => {
        const focused = hunt.pins.find((p) => p.id === focusedPinId);
        const label = focused && remainingLabel(focused);
        return label ? (
          <span
            className="badge badge--gold player-remaining"
            data-testid="ar-pin-remaining"
          >
            {label}
          </span>
        ) : null;
      })()}

      <ARViewport
        hunt={arHunt!}
        sensorHub={sensorHubRef.current!}
        preferredMode={preferredMode}
        coinStyle={coinStyle}
        showHorizon={showHorizon}
        powerSaver={powerSaver}
        isSummoning={isSummoning}
        recenterNonce={recenterNonce}
        cameraRestartNonce={cameraRestartNonce}
        externalCollectedPinIds={localCollectedIds}
        simulatorInputRef={simulatorInputRef}
        alignmentRef={alignmentRef}
        onTelemetry={handleTelemetry}
        onPinCollected={handlePinCollected}
        onFocusChange={handleFocusChange}
        onProviderResolved={handleProviderResolved}
        onCameraFrozenChange={handleCameraFrozenChange}
      />

      <TrailheadARHud
        huntName={hunt.name || 'Loota Hunt'}
        huntType={hunt.type === 'proximity' ? 'proximity' : 'geolocation'}
        collectedCount={Math.max(myCollectedCount, totalCollectedCount)}
        remainingCount={remainingCount}
        bounceScore={bounceScore}
        telemetry={telemetry}
        anchors={anchors}
        activeMode={resolvedMode}
        coinStyle={coinStyle}
        showHorizon={showHorizon}
        powerSaver={powerSaver}
        isSummoning={isSummoning}
        muted={muted}
        cameraFrozen={cameraFrozen}
        cameraFrozenReason={cameraFrozenReason}
        onSummonStart={() => setIsSummoning(true)}
        onSummonEnd={() => setIsSummoning(false)}
        onModeChange={(nextMode) => {
          if (nextMode !== 'simulator') void sensorHubRef.current?.requestPermissions();
          setIsSummoning(false);
          setPreferredMode(nextMode);
          setResolvedMode(nextMode);
        }}
        onCoinStyleChange={setCoinStyle}
        onToggleHorizon={() => setShowHorizon((v) => !v)}
        onTogglePowerSaver={() => {
          setPowerSaver((prev) => {
            const next = !prev;
            pushToast(
              next
                ? 'Battery saver is on. The picture is a little softer.'
                : 'Battery saver is automatic again.',
              'info'
            );
            return next;
          });
        }}
        onEnterWalkMode={
          hunt.type === 'geolocation'
            ? () => {
                setIsSummoning(false);
                setWalkMode(true);
                pushToast('Camera off. Follow the arrow to save battery.', 'ok');
              }
            : undefined
        }
        onToggleMute={() => {
          setMuted((prev) => {
            audioRef.current?.setMuted(!prev);
            return !prev;
          });
        }}
        onRecenter={async () => {
          if (alignmentRef.current) {
            const res = await alignmentRef.current.realignToMap();
            if (res.accuracyMeters !== null) {
              pushToast(`Loot lined up with the map again (GPS ±${res.accuracyMeters}m)`, 'ok');
            } else if (
              hunt.type === 'geolocation' &&
              sensorHubRef.current?.getGpsStatus() === 'denied'
            ) {
              pushToast(
                'Location is blocked — enable Location for Safari/Chrome in Settings.',
                'danger'
              );
            } else if (
              hunt.type === 'geolocation' &&
              sensorHubRef.current?.getGpsStatus() === 'coarse'
            ) {
              pushToast(
                sensorHubRef.current.getGpsError() ||
                  'Location is approximate — enable Precise Location in browser Settings.',
                'warn'
              );
            } else {
              pushToast(
                hunt.type === 'geolocation'
                  ? 'Still waiting for GPS signal — try stepping near a window.'
                  : 'Loot lined up again.',
                'info'
              );
            }
          } else {
            setRecenterNonce((n) => n + 1);
            pushToast('Loot lined up again.', 'info');
          }
        }}
        onReloadCamera={handleReloadCamera}
        onDismissCameraFrozen={() => {
          setCameraFrozen(false);
          setCameraFrozenReason(null);
        }}
        onNudgeYaw={(deltaDeg) => {
          alignmentRef.current?.nudgeYawDeg(deltaDeg);
        }}
        onSetManualYawOffset={(offsetDeg) => {
          alignmentRef.current?.setManualYawOffsetDeg(offsetDeg);
        }}
        onResetManualYawOffset={() => {
          alignmentRef.current?.resetManualYawOffset();
          pushToast('Back to your phone’s compass', 'info');
        }}
        onShowHelp={() => setShowHowTo(true)}
        onExit={() => router.push(`/hunt/${hunt.id}`)}
        simulatorInputRef={simulatorInputRef}
      />
    </div>
  );
};
