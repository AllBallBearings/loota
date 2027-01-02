'use client';

import { isPinExhausted, pinCollectors, PRIZE_TIER_LABELS, withPinsHidden } from '@/lib/loot';
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { MapContainer } from '@/components/MapContainer';
import { MapComponentRef } from '@/components/MapComponent';
import { ProximityContainer } from '@/components/ProximityContainer';
import { LootLocationsList } from '@/components/LootLocationsList';
import { UniversalLinkGenerator } from '@/components/UniversalLinkGenerator';
import { StartCountdown } from '@/components/StartCountdown';
import { PinEditor } from '@/components/PinEditor';
import { Icons } from '@/components/Icons';
import { TopBar } from '@/components/AppShell';
import { LootToken3D } from '@/components/LootToken3D';
import { ToastStack, ToastItem, ConfirmModal } from '@/components/ToastStack';
import { getSavedAdminKey, hostHeaders, saveAdminKey } from '@/lib/hostIdentity';
import { getOrCreateWebPlayer } from '@/lib/webIdentity';
import { PinData, HuntData } from '@/types/hunt';

// Re-export PinData for backward compatibility
export type { PinData };

type DockTab = 'loot' | 'crew' | 'share' | 'host';

export default function HuntViewerPage() {
  const params = useParams();
  const huntId = params.huntId as string;

  const [hunt, setHunt] = useState<HuntData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [activeTab, setActiveTab] = useState<DockTab>('loot');
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [podiumOpen, setPodiumOpen] = useState(true);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [idCopied, setIdCopied] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'resetLoot' | 'clearLooters' | 'endHunt' | null>(null);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [editingPins, setEditingPins] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);
  const mapRef = useRef<MapComponentRef | null>(null);
  const railRef = useRef<HTMLElement | null>(null);

  const pushToast = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const fetchHunt = useCallback(async () => {
    if (!huntId) return;
    try {
      const userId = getOrCreateWebPlayer().userId;
      setPlayerId(userId);
      const response = await fetch(`/api/client/hunts/${huntId}${userId ? `?userId=${userId}` : ''}`, {
        headers: hostHeaders(huntId),
      });
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to fetch hunt');
      }
      const data: HuntData = await response.json();
      // Only fully exhausted pins read as claimed on the map and loot list.
      setHunt(withPinsHidden(data, new Set(data.pins.filter(isPinExhausted).map((p) => p.id)), 'taken'));
      setError(null);
    } catch (err) {
      console.error('Error fetching hunt:', err);
      setError((err as Error).message || 'An unknown error occurred.');
    } finally {
      setLoading(false);
    }
  }, [huntId]);

  useEffect(() => {
    if (!huntId) {
      setLoading(false);
      setError('Hunt ID is missing.');
      return;
    }

    fetchHunt();
    const refresh = () => {
      if (!document.hidden) void fetchHunt();
    };
    const pollInterval = setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [huntId, fetchHunt]);

  const handlePinClick = useCallback((pinId: string) => {
    setSelectedPinId((prev) => (prev === pinId ? null : pinId));
    if (mapRef.current) {
      mapRef.current.highlightPin(pinId);
    } else if ((window as unknown as { highlightMapPin?: (id: string) => void }).highlightMapPin) {
      (window as unknown as { highlightMapPin: (id: string) => void }).highlightMapPin(pinId);
    }
  }, []);

  const commenceLooting = async () => {
    const response = await fetch(`/api/hunts/${huntId}/start`, {
      method: 'POST',
      headers: hostHeaders(huntId),
    });
    if (!response.ok) {
      const errorData = await response.json();
      pushToast(errorData.error || 'Could not start the hunt.', 'danger');
      return;
    }
    await fetchHunt();
    pushToast('Looting has commenced!', 'ok');
  };

  const executeHostAction = async () => {
    if (!hunt || !confirmAction) return;

    const isResetLoot = confirmAction === 'resetLoot';
    const isEnd = confirmAction === 'endHunt';
    setResetting(true);
    try {
      const response = await fetch(isEnd ? `/api/hunts/${huntId}/end` : `/api/client/hunts/${huntId}/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...hostHeaders(huntId) },
        body: JSON.stringify({
          resetPins: isResetLoot,
          clearParticipants: !isResetLoot,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || errorData.error || 'Failed to update hunt');
      }

      await fetchHunt();
      setConfirmAction(null);
      pushToast(
        isEnd
          ? 'Hunt ended. Winners can see their results now.'
          : isResetLoot
          ? 'All loot is back in play!'
          : 'All players were removed.',
        'ok'
      );
    } catch (err) {
      console.error('Error executing host action:', err);
      pushToast((err as Error).message || 'Action failed. Please try again.', 'danger');
    } finally {
      setResetting(false);
    }
  };

  const unlockHostControls = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = adminKeyInput.trim();
    if (!key) return;
    const previous = getSavedAdminKey();
    saveAdminKey(key);
    const response = await fetch(`/api/client/hunts/${huntId}`, { headers: hostHeaders(huntId) });
    const data: HuntData | null = response.ok ? await response.json() : null;
    if (!data?.canManage) {
      saveAdminKey(previous);
      pushToast('That key does not unlock this hunt.', 'danger');
      return;
    }
    setAdminKeyInput('');
    await fetchHunt();
    setActiveTab('host');
  };

  const copyHuntId = async () => {
    if (!hunt) return;
    try {
      await navigator.clipboard.writeText(hunt.id);
      setIdCopied(true);
      pushToast('Hunt ID copied!', 'ok');
      setTimeout(() => setIdCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy hunt id:', err);
    }
  };

  if (loading) {
    return (
      <div className="fullstate">
        <div className="fullstate__inner">
          <LootToken3D type="coin" size="md" />
          <h2 style={{ fontSize: '1.2rem' }}>Loading hunt…</h2>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="fullstate">
        <div className="fullstate__inner">
          <span className="empty__icon" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
            <Icons.Warning size={22} weight="fill" />
          </span>
          <h2 style={{ fontSize: '1.25rem' }}>Could not load hunt</h2>
          <p style={{ margin: 0, fontSize: '0.86rem' }}>{error}</p>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
              Try again
            </button>
            <Link href="/" className="btn btn--subtle">
              Host a hunt
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!hunt) {
    return (
      <div className="fullstate">
        <div className="fullstate__inner">
          <span className="empty__icon">
            <Icons.Search size={22} />
          </span>
          <h2 style={{ fontSize: '1.25rem' }}>Hunt not found</h2>
          <p style={{ margin: 0, fontSize: '0.86rem' }}>
            This treasure hunt doesn&apos;t exist or has been removed.
          </p>
          <Link href="/" className="btn btn--primary">
            Host a new hunt
          </Link>
        </div>
      </div>
    );
  }

  const isHuntCreator = Boolean(hunt.canManage);
  const hasUserJoined = hunt.participants.some((p) => p.user.id === playerId);
  const allLootCollected = hunt.pins.length > 0 && hunt.pins.every((pin) => pin.collectedByUserId);
  // A host can end a hunt with loot still hidden.
  const isOver = allLootCollected || Boolean(hunt.isCompleted);

  const collectors = hunt.pins.reduce((acc, pin) => {
    for (const c of pinCollectors(pin)) {
      acc[c.userId] ??= { user: { id: c.userId, name: c.name }, pins: [] };
      acc[c.userId].pins.push({ ...pin, collectedAt: c.collectedAt });
    }
    return acc;
  }, {} as Record<string, { user: { id: string; name: string }; pins: PinData[] }>);

  const proximityPins = hunt.pins.filter(
    (p): p is Required<Pick<PinData, 'id' | 'distanceFt' | 'directionStr' | 'x' | 'y'>> =>
      p.distanceFt !== undefined &&
      p.directionStr !== undefined &&
      p.x !== undefined &&
      p.y !== undefined
  );

  const geolocationPins = hunt.pins.filter(
    (p): p is Required<Pick<PinData, 'id' | 'lat' | 'lng'>> =>
      p.lat !== undefined && p.lng !== undefined
  );

  const getInitials = (name: string) => {
    if (!name) return '?';
    return (
      name
        .split(/\s+/)
        .filter(Boolean)
        .map((segment) => segment[0]?.toUpperCase() ?? '')
        .join('')
        .slice(0, 2) || '?'
    );
  };

  const getLatestCollectionTime = (pins: PinData[]) =>
    pins.reduce((latest, pin) => {
      if (!pin.collectedAt) return latest;
      const timestamp = new Date(pin.collectedAt).getTime();
      return timestamp > latest ? timestamp : latest;
    }, 0);

  const sortedCollectors = Object.values(collectors).sort((a, b) => {
    const diff = b.pins.length - a.pins.length;
    if (diff !== 0) return diff;
    return getLatestCollectionTime(a.pins) - getLatestCollectionTime(b.pins);
  });

  const totalPinsPlaced = hunt.pinCount ?? hunt.pins.length;
  const collectedCount = hunt.pins.filter((p) => p.collectedByUserId).length;
  const completionPct =
    totalPinsPlaced > 0 ? Math.round((collectedCount / totalPinsPlaced) * 100) : 0;
  const isProximity = hunt.type === 'proximity';
  const hasGiftCards = hunt.pins.some((p) => p.objectType === 'giftCard');

  return (
    <div className="app app--locked">
      <TopBar
        centerSlot={
          isOver ? (
            <span className="badge badge--gold">
              <Icons.Trophy size={13} weight="fill" />
              Hunt Complete
            </span>
          ) : (
            <span className="badge badge--meadow">
              <span className="live-dot" />
              {hunt.awaitingStart ? 'Not started yet' : 'Live now'}
            </span>
          )
        }
      />

      {/* ---------------- Compact Command Strip ---------------- */}
      <section className="command-strip" aria-label="Hunt overview">
        <div className="command-strip__identity">
          <div className="command-strip__title-wrap">
            <div className="command-strip__title-row">
              <h1 className="command-strip__title">{hunt.name || 'Untitled Hunt'}</h1>
              <span className={`badge ${isProximity ? 'badge--sky' : 'badge--gold'}`}>
                {isProximity ? <Icons.Proximity size={12} /> : <Icons.Map size={12} />}
                {isProximity ? `Proximity ${hunt.proximityRadiusFt ?? 100}ft` : 'GPS Map'}
              </span>
              <span className={`badge ${hunt.prizeTier === 'VERIFIED' ? 'badge--meadow' : hunt.prizeTier === 'HOST_SUPPLIED' ? 'badge--gold' : 'badge--muted'}`} data-testid="hunt-prize-tier">
                {PRIZE_TIER_LABELS[hunt.prizeTier ?? 'FOR_FUN']}
              </span>
            </div>

            <div className="command-strip__meta">
              {hunt.creator && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span className="avatar" style={{ width: 20, height: 20, fontSize: '0.6rem', borderRadius: 6 }}>
                    {getInitials(hunt.creator.name)}
                  </span>
                  Hosted by <strong style={{ color: 'var(--ink)' }}>{hunt.creator.name}</strong>
                </span>
              )}
              <button
                type="button"
                className="chip-copy"
                onClick={copyHuntId}
                title="Copy full hunt ID"
              >
                {idCopied ? <Icons.Check size={12} weight="fill" /> : <Icons.Copy size={12} />}
                #{hunt.id.substring(0, 8)}
              </button>
              {hunt.creatorContact?.phone && (
                <span className="badge badge--meadow">
                  <Icons.Phone size={12} />
                  {hunt.creatorContact.phone}
                </span>
              )}
              {hunt.creatorContact?.email && (
                <span className="badge badge--meadow">
                  <Icons.Email size={12} />
                  {hunt.creatorContact.email}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Telemetry Stat Pills */}
        <div className="command-strip__stats">
          <div className="stat-pill">
            <Icons.Treasure size={17} weight="fill" style={{ color: 'var(--gold-dark)' }} />
            <div>
              <span className="stat-pill__label">Loot</span>
              <span className="stat-pill__val">{totalPinsPlaced}</span>
            </div>
          </div>

          <div className="stat-pill">
            <Icons.Check size={17} weight="fill" style={{ color: 'var(--meadow)' }} />
            <div>
              <span className="stat-pill__label">Claimed</span>
              <span className="stat-pill__val stat-pill__val--meadow">{collectedCount}</span>
            </div>
          </div>

          <div className="stat-pill">
            <Icons.Users size={17} weight="fill" style={{ color: 'var(--sky)' }} />
            <div>
              <span className="stat-pill__label">Crew</span>
              <span className="stat-pill__val">{hunt.participants.length}</span>
            </div>
          </div>

          <div className="stat-pill stat-pill--progress">
            <div className="stat-pill__prog-top">
              <span className="stat-pill__label">{isOver ? 'Finished' : 'Progress'}</span>
              <span className="stat-pill__val" style={{ fontSize: '0.78rem' }}>
                {completionPct}%
              </span>
            </div>
            <div className="progress">
              <div className="progress__fill" style={{ width: `${completionPct}%` }} />
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="command-strip__actions">

          {!isOver && (
            <Link href={`/hunt/${hunt.id}/play`} className="btn btn--primary play-btn" data-testid="play-in-ar-link">
              <Icons.Lightning size={20} weight="fill" />
              {hasUserJoined ? 'Keep Playing' : 'Play in AR'}
            </Link>
          )}

          <button
            type="button"
            className={`btn ${activeTab === 'share' && !railCollapsed ? 'btn--gold' : 'btn--subtle'}`}
            onClick={() => {
              setRailCollapsed(false);
              setActiveTab('share');
              // On a phone the panel sits below the map.
              setTimeout(() => railRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 0);
            }}
          >
            <Icons.Qr size={17} />
            Invite
          </button>

          <button
            type="button"
            className="btn btn--ghost desktop-only"
            onClick={() => setRailCollapsed((c) => !c)}
            title={railCollapsed ? 'Show command rail' : 'Expand full-screen stage'}
            aria-label={railCollapsed ? 'Expand side panel' : 'Collapse side panel'}
          >
            {railCollapsed ? <Icons.Collapse size={15} /> : <Icons.Expand size={15} />}
          </button>
        </div>
      </section>

      {!isOver && hunt.hostNote && (
        <p className="host-note host-note--strip">
          <strong>{hunt.creator?.name || 'Your host'} says:</strong> {hunt.hostNote}
        </p>
      )}

      {hunt.awaitingStart && (
        <section className="start-panel" aria-label="Hunt start" data-testid="host-start-panel">
            <span className="start-panel__text">
              {isHuntCreator && !hunt.startsAt ? (
                <strong>Press Commence Looting when everyone is ready.</strong>
              ) : (
                <StartCountdown startsAt={hunt.startsAt} startsInMs={hunt.startsInMs} />
              )}{' '}
              Loot stays hidden until then ({hunt.pinCount} {hunt.pinCount === 1 ? 'drop' : 'drops'}).
            </span>
            {isHuntCreator && (
              <>
                <button type="button" className="btn btn--subtle" onClick={() => setEditingPins(true)}>
                  Edit Pins
                </button>
                <button type="button" className="btn btn--primary" onClick={commenceLooting}>
                  <Icons.Lightning size={16} weight="fill" />
                  Commence Looting
                </button>
              </>
            )}
        </section>
      )}

      {editingPins && hunt.awaitingStart && (
        <PinEditor
          huntId={hunt.id}
          onClose={(saved) => {
            setEditingPins(false);
            if (saved) {
              pushToast('Pins saved.', 'ok');
              void fetchHunt();
            }
          }}
        />
      )}

      {/* ---------------- 2-Column Zero-Scroll Command Deck ---------------- */}
      <main className={`command-deck ${railCollapsed ? 'command-deck--collapsed' : ''}`}>
        {/* Left Interactive Field Stage */}
        <section className="command-stage" aria-label={isProximity ? 'Proximity radar' : 'Hunt map'}>
          <div className="stage-hud">
            <div className="hud">
              {isProximity ? (
                <Icons.Proximity size={15} weight="fill" style={{ color: 'var(--sky)' }} />
              ) : (
                <Icons.Map size={15} weight="fill" style={{ color: 'var(--blaze)' }} />
              )}
              <span>{isProximity ? 'Radar' : 'Map'}</span>
              <span className="hud__sep" />
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.73rem' }}>
                <span className="legend-dot legend-dot--open" /> Coin
              </span>
              {hasGiftCards && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.73rem' }}>
                  <span className="legend-dot legend-dot--gift" /> Gift
                </span>
              )}
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.73rem' }}>
                <span className="legend-dot legend-dot--claimed" /> Claimed
              </span>
            </div>

            <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.4rem' }}>
              {!isProximity && (
                <button
                  type="button"
                  className="btn btn--subtle btn--xs"
                  data-testid="hunt-my-gps-btn"
                  onClick={() => mapRef.current?.recenterToUser()}
                >
                  <Icons.Locate size={14} weight="fill" />
                  <span className="canvas__label">My GPS</span>
                </button>
              )}
              {!isProximity && geolocationPins.length > 0 && (
                <button
                  type="button"
                  className="btn btn--subtle btn--xs"
                  onClick={() => mapRef.current?.fitAllPins()}
                >
                  <Icons.Target size={14} />
                  <span className="canvas__label">Fit all pins</span>
                </button>
              )}
              {railCollapsed && (
                <button
                  type="button"
                  className="btn btn--gold btn--xs"
                  onClick={() => setRailCollapsed(false)}
                >
                  <Icons.Sidebar size={14} />
                  Show panel
                </button>
              )}
            </div>
          </div>

          <div className="command-stage__canvas">
            <div className="map-container-modern">
              {isProximity ? (
                <ProximityContainer
                  initialPins={proximityPins}
                  showLootPanel={false}
                  proximityRadiusFt={hunt.proximityRadiusFt ?? 100}
                  highlightedPinId={selectedPinId}
                  onPinClick={handlePinClick}
                />
              ) : (
                <MapContainer
                  initialPins={geolocationPins}
                  focusOnMarkers={true}
                  onPinHighlight={setSelectedPinId}
                  mapRefExternal={mapRef}
                  onLocationError={(message) => pushToast(message, 'warn')}
                />
              )}
            </div>
          </div>

          {/* Floating Collapsible Victory Podium when All Loot is Collected */}
          {isOver && (
            <div className="victory-banner">
              <div className="victory-banner__head">
                <div className="victory-banner__trophy">
                  <Icons.Trophy size={20} weight="fill" />
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <p
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-data)',
                      fontSize: '0.65rem',
                      fontWeight: 800,
                      letterSpacing: '0.12em',
                      textTransform: 'uppercase',
                      color: 'var(--gold-text)',
                    }}
                  >
                    Hunt Complete
                  </p>
                  <h2 style={{ fontSize: '1.08rem' }}>{allLootCollected ? 'All loot found!' : 'The host ended the hunt'}</h2>
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--xs"
                  onClick={() => setPodiumOpen((o) => !o)}
                  aria-expanded={podiumOpen}
                >
                  {podiumOpen ? 'Hide' : 'Results'}
                </button>
              </div>

              {podiumOpen && (
                <div className="victory-banner__list">
                  {sortedCollectors.length > 0 ? (
                    sortedCollectors.map((collector, index) => {
                      const isWinner = collector.user.id === hunt.winnerId;
                      const showContact = isWinner && isHuntCreator && hunt.winnerContact;
                      return (
                        <div
                          key={collector.user.id}
                          className={`podium-row ${index === 0 ? 'podium-row--lead' : ''}`}
                        >
                          <span className="podium-row__rank">
                            {index === 0 ? <Icons.Crown size={16} weight="fill" /> : `#${index + 1}`}
                          </span>
                          <span className={`avatar ${index === 0 ? 'avatar--lead' : ''}`}>
                            {getInitials(collector.user.name)}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="podium-row__name">{collector.user.name}</div>
                            {showContact && (hunt.winnerContact?.phone || hunt.winnerContact?.email) && (
                              <div className="podium-row__contact">
                                {hunt.winnerContact.phone}
                                {hunt.winnerContact.phone && hunt.winnerContact.email && ' · '}
                                {hunt.winnerContact.email}
                              </div>
                            )}
                          </div>
                          <div className="podium-row__score">
                            <div className="podium-row__score-val">{collector.pins.length}</div>
                            <div className="podium-row__score-lbl">
                              {collector.pins.length === 1 ? 'drop' : 'drops'}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div style={{ padding: '0.5rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--ink-3)' }}>
                      Nobody collected any loot this time.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Tabbed Command Dock (Internal Scroll, Zero Page Scroll) */}
        {!railCollapsed && (
          <aside ref={railRef} className="command-rail" aria-label="Hunt details and controls">
            <div className="rail-tabs" role="tablist" aria-label="Command dock tabs">
              <button
                type="button"
                role="tab"
                className="rail-tab"
                aria-selected={activeTab === 'loot'}
                onClick={() => setActiveTab('loot')}
              >
                <Icons.Treasure size={14} weight="fill" />
                Loot
                <span className="rail-tab__count">
                  {collectedCount}/{totalPinsPlaced}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                className="rail-tab"
                aria-selected={activeTab === 'crew'}
                onClick={() => setActiveTab('crew')}
              >
                <Icons.Users size={14} weight="fill" />
                Crew
                <span className="rail-tab__count">{hunt.participants.length}</span>
              </button>

              <button
                type="button"
                role="tab"
                className="rail-tab"
                aria-selected={activeTab === 'share'}
                onClick={() => setActiveTab('share')}
              >
                <Icons.Qr size={14} weight="fill" />
                Share
              </button>

              {isHuntCreator && (
                <button
                  type="button"
                  role="tab"
                  className="rail-tab"
                  aria-selected={activeTab === 'host'}
                  onClick={() => setActiveTab('host')}
                >
                  <Icons.Sliders size={14} weight="fill" />
                  Host
                </button>
              )}
            </div>

            <div className="rail-pane">
              {/* TAB 1 — LOOT STASHES */}
              {activeTab === 'loot' && (
                <>
                  {!hasUserJoined && !isHuntCreator && !isOver && (
                    <div className="notice notice--sky desktop-only">
                      <Icons.Lightbulb size={18} weight="fill" style={{ color: 'var(--sky-dark)', flexShrink: 0 }} />
                      <span>
                        <strong>Play on your phone.</strong> Open Invite and point your phone camera at the code.
                      </span>
                    </div>
                  )}

                  {hasUserJoined && !isHuntCreator && !isOver && (
                    <div className="notice notice--meadow">
                      <Icons.Check size={18} weight="fill" style={{ color: 'var(--meadow-dark)', flexShrink: 0 }} />
                      <span>
                        <strong>You&apos;re in the hunt!</strong> Tap any loot below to find it on the map.
                      </span>
                    </div>
                  )}

                  {hunt.awaitingStart ? (
                    <div className="empty">
                      <span className="empty__title">Loot is hidden</span>
                      <span className="empty__text">It appears when the hunt begins.</span>
                    </div>
                  ) : (
                    <LootLocationsList
                      pins={hunt.pins}
                      onPinClick={handlePinClick}
                      selectedPinId={selectedPinId}
                      bare
                    />
                  )}
                </>
              )}

              {/* TAB 2 — CREW & LIVE LEADERBOARD */}
              {activeTab === 'crew' && (
                <>
                  {sortedCollectors.length > 0 && (
                    <div className="panel">
                      <div className="panel__head">
                        <Icons.Trophy size={16} weight="fill" style={{ color: 'var(--gold-dark)' }} />
                        <span className="panel__title">Live Standings</span>
                        <span className="panel__meta">{sortedCollectors.length} scoring</span>
                      </div>
                      <div className="panel__body panel__body--flush" style={{ display: 'grid', gap: '0.35rem' }}>
                        {sortedCollectors.map((collector, index) => {
                          const isWinner = collector.user.id === hunt.winnerId;
                          const showContact = isWinner && isHuntCreator && hunt.winnerContact;
                          return (
                            <div
                              key={collector.user.id}
                              className={`podium-row ${index === 0 ? 'podium-row--lead' : ''}`}
                            >
                              <span className="podium-row__rank">
                                {index === 0 ? <Icons.Crown size={15} weight="fill" /> : `#${index + 1}`}
                              </span>
                              <span className={`avatar ${index === 0 ? 'avatar--lead' : ''}`}>
                                {getInitials(collector.user.name)}
                              </span>
                              <div style={{ minWidth: 0 }}>
                                <div className="podium-row__name">{collector.user.name}</div>
                                {showContact && (hunt.winnerContact?.phone || hunt.winnerContact?.email) && (
                                  <div className="podium-row__contact">
                                    {hunt.winnerContact.phone}
                                    {hunt.winnerContact.phone && hunt.winnerContact.email && ' · '}
                                    {hunt.winnerContact.email}
                                  </div>
                                )}
                              </div>
                              <div className="podium-row__score">
                                <div className="podium-row__score-val">{collector.pins.length}</div>
                                <div className="podium-row__score-lbl">
                                  {collector.pins.length === 1 ? 'pin' : 'pins'}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="panel">
                    <div className="panel__head">
                      <Icons.Users size={16} weight="fill" style={{ color: 'var(--sky)' }} />
                      <span className="panel__title">Players</span>
                      <span className="panel__meta">{hunt.participants.length}</span>
                    </div>
                    <div className="panel__body panel__body--flush">
                      {hunt.participants.length > 0 ? (
                        hunt.participants.map((p) => (
                          <div key={p.id} className="person-row">
                            <span className="avatar">{getInitials(p.user.name)}</span>
                            <span className="person-row__name">{p.user.name}</span>
                            <span className="person-row__meta">
                              {new Date(p.joinedAt).toLocaleDateString()}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="empty">
                          <span className="empty__icon">
                            <Icons.Users size={20} />
                          </span>
                          <span className="empty__title">No players yet</span>
                          <span className="empty__text">
                            Share the link or QR code so friends can jump in.
                          </span>
                          <button
                            type="button"
                            className="btn btn--gold btn--xs"
                            onClick={() => setActiveTab('share')}
                          >
                            <Icons.Qr size={14} />
                            Show QR code
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* TAB 3 — SHARE & SCANNABLE IPHONE QR PASS */}
              {activeTab === 'share' && (
                <UniversalLinkGenerator huntId={hunt.id} showQr={true} />
              )}

              {/* TAB 4 — HOST CONTROLS */}
              {activeTab === 'host' && isHuntCreator && (
                <div className="panel">
                  <div className="panel__head">
                    <Icons.Sliders size={16} weight="fill" style={{ color: 'var(--blaze)' }} />
                    <span className="panel__title">Host Controls</span>
                  </div>
                  <div className="panel__body" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--ink-2)' }}>
                      Finish the hunt for everyone, or set it up for another round with the same loot.
                    </p>

                    {!isOver && !hunt.awaitingStart && (
                      <button
                        type="button"
                        className="btn btn--gold btn--block"
                        onClick={() => setConfirmAction('endHunt')}
                        disabled={resetting}
                      >
                        <Icons.Trophy size={16} />
                        {hunt.prizes?.length ? 'End Hunt & Release Prizes' : 'End Hunt'}
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn btn--subtle btn--block"
                      onClick={() => setConfirmAction('resetLoot')}
                      disabled={resetting || collectedCount === 0}
                    >
                      <Icons.Refresh size={16} />
                      Put All Loot Back
                    </button>

                    <button
                      type="button"
                      className="btn btn--danger btn--block"
                      onClick={() => setConfirmAction('clearLooters')}
                      disabled={resetting || hunt.participants.length === 0}
                    >
                      <Icons.Users size={16} />
                      Remove All Players
                    </button>

                  </div>
                </div>
              )}

              {!isHuntCreator && (
                <details className="host-unlock">
                  <summary>Run this hunt?</summary>
                  <form onSubmit={unlockHostControls}>
                    <p>
                      Host controls appear on the device that published the hunt. On any other device, use the admin key.
                    </p>
                    <input
                      type="password"
                      className="input"
                      aria-label="Admin key"
                      placeholder="Admin key"
                      autoComplete="off"
                      value={adminKeyInput}
                      onChange={(e) => setAdminKeyInput(e.target.value)}
                    />
                    <button type="submit" className="btn btn--subtle btn--block">
                      <Icons.Lock size={15} />
                      Unlock host controls
                    </button>
                  </form>
                </details>
              )}
            </div>
          </aside>
        )}
      </main>

      {/* Tactile In-App Confirmation Modal (replaces window.confirm) */}
      <ConfirmModal
        open={confirmAction !== null}
        title={
          confirmAction === 'endHunt' ? 'End the hunt now?' : confirmAction === 'resetLoot' ? 'Put all loot back?' : 'Remove all players?'
        }
        description={
          confirmAction === 'endHunt'
            ? 'Nobody can collect more after this.'
            : confirmAction === 'resetLoot'
            ? 'Every loot drop can be collected again, and the scores go back to zero.'
            : 'Everyone who joined will have to join again.'
        }
        bullets={
          confirmAction === 'endHunt'
            ? hunt.prizes?.length
              ? ['The grand prize goes to whoever has the most coins', 'Winners see their codes on their own phone']
              : ['Whoever has the most coins wins']
            : confirmAction === 'resetLoot'
            ? [
                'Everyone who joined stays in the hunt',
                'Unverified gift cards go back in the pool',
                'Cannot be undone',
              ]
            : [
                'Loot that was collected stays collected',
                'Players can rejoin anytime with the link or QR code',
              ]
        }
        confirmLabel={
          confirmAction === 'endHunt' ? 'End Hunt' : confirmAction === 'resetLoot' ? 'Put Loot Back' : 'Remove Players'
        }
        danger={confirmAction === 'clearLooters'}
        busy={resetting}
        onConfirm={executeHostAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
