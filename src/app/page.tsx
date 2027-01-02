'use client';

import { StartSetup, buildStartRequest, EMPTY_START_DRAFT, type StartDraft } from '@/components/StartSetup';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import MapComponent, { MapComponentRef, MapMarker } from '../components/MapComponent';
import ProximityComponent, { ProximityComponentRef, ProximityMarkerData } from '../components/ProximityComponent';
import { Icons } from '../components/Icons';
import { TopBar } from '../components/AppShell';
import { LootToken3D } from '../components/LootToken3D';
import { QRCodeSvg } from '../components/QRCodeSvg';
import { ToastStack, ToastItem } from '../components/ToastStack';
import {
  getHostProfile,
  getHostedHunts,
  getSavedAdminKey,
  rememberHostedHunt,
  saveHostProfile,
  type HostedHunt,
} from '../lib/hostIdentity';
import {
  PrizeSetup,
  buildPrizeRequest,
  EMPTY_PIN_DRAFT,
  EMPTY_PRIZE_DRAFT,
  type PinPrizeDraft,
  type PrizeDraft,
} from '../components/PrizeSetup';

const PROXIMITY_RADIUS_OPTIONS = [
  { ft: 10, label: 'Tight', sub: 'Room / Patio' },
  { ft: 50, label: 'Medium', sub: 'Yard / Plaza' },
  { ft: 100, label: 'Wide', sub: 'Park / Field' },
] as const;

const CONFETTI_PIECES = [
  { left: '8%', color: '#FFC21A', delay: '0s' },
  { left: '18%', color: '#FF5428', delay: '0.15s' },
  { left: '31%', color: '#18A957', delay: '0.08s' },
  { left: '44%', color: '#1E88E5', delay: '0.22s' },
  { left: '58%', color: '#8B5CF6', delay: '0.05s' },
  { left: '70%', color: '#FFC21A', delay: '0.18s' },
  { left: '82%', color: '#FF5428', delay: '0.1s' },
  { left: '91%', color: '#18A957', delay: '0.25s' },
];

type AccordionKey = 'mode' | 'details' | 'contact' | 'prizes';

export default function HuntCreatorStudio() {
  const [currentHuntType, setCurrentHuntType] = useState<'geolocation' | 'proximity'>('geolocation');
  const [currentLootType, setCurrentLootType] = useState<string>('coin');
  const [mapMarkers, setMapMarkers] = useState<MapMarker[]>([]);
  const [proximityMarkers, setProximityMarkers] = useState<ProximityMarkerData[]>([]);
  const [huntName, setHuntName] = useState<string>('');
  const [userName, setUserName] = useState<string>('');
  const [creatorPhone, setCreatorPhone] = useState<string>('');
  const [creatorEmail, setCreatorEmail] = useState<string>('');
  const [preferredContactMethod, setPreferredContactMethod] = useState<'phone' | 'email'>('phone');
  const [hostedHunts, setHostedHunts] = useState<HostedHunt[]>([]);
  const [generatedUrl, setGeneratedUrl] = useState<string>('');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [isLoading, setIsLoading] = useState(false);
  const [hostNote, setHostNote] = useState('');
  const [startDraft, setStartDraft] = useState<StartDraft>(EMPTY_START_DRAFT);
  const [proximityRadiusFt, setProximityRadiusFt] = useState(100);
  const [mapView, setMapView] = useState<'roadmap' | 'satellite'>('roadmap');
  const [dockOpen, setDockOpen] = useState(true);
  const [mobilePane, setMobilePane] = useState<'canvas' | 'setup'>('canvas');
  const [isLocatingGps, setIsLocatingGps] = useState(false);

  // Smart collapsible accordion state: Mode + Details open, Contact auto-collapses once saved
  const [openSteps, setOpenSteps] = useState<Record<AccordionKey, boolean>>({
    mode: true,
    details: true,
    contact: false,
    prizes: false,
  });

  const [prizeDraft, setPrizeDraft] = useState<PrizeDraft>(EMPTY_PRIZE_DRAFT);
  const [pinDrafts, setPinDrafts] = useState<Record<'geolocation' | 'proximity', PinPrizeDraft[]>>({
    geolocation: [],
    proximity: [],
  });

  // Only show validation errors after a field is touched or the user attempts to launch
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  // In-app toast stack (replaces window.alert)
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3800);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const mapComponentRef = useRef<MapComponentRef>(null);
  const proximityComponentRef = useRef<ProximityComponentRef>(null);

  const activePinCount = currentHuntType === 'geolocation' ? mapMarkers.length : proximityMarkers.length;
  const isPhoneMissing = !creatorPhone.trim();
  const isEmailMissing = !creatorEmail.trim();
  const isHuntNameMissing = !huntName.trim();
  const isUserNameMissing = !userName.trim();
  const isContactIncomplete = isPhoneMissing || isEmailMissing;

  const detailsDone = !isHuntNameMissing && !isUserNameMissing;
  const contactDone = !isContactIncomplete;
  const pinsDone = activePinCount > 0;

  const readyStepsCount = [pinsDone, detailsDone, contactDone].filter(Boolean).length;
  const readinessPct = Math.round((readyStepsCount / 3) * 100);
  const placedMarkers = currentHuntType === 'geolocation' ? mapMarkers : proximityMarkers;
  const hasEmptyGiftCards =
    prizeDraft.tier === 'FOR_FUN' && placedMarkers.some((pin) => pin.objectType === 'giftCard');

  const showError = (field: string, missing: boolean) =>
    missing && (attemptedSubmit || Boolean(touched[field]));

  const toggleStep = (key: AccordionKey) => {
    setOpenSteps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // On a phone the loot list covers the map, so it starts folded.
  useEffect(() => {
    if (window.matchMedia('(max-width: 1023px)').matches) setDockOpen(false);
  }, []);

  const focusStep = (key: AccordionKey, inputId?: string) => {
    setMobilePane('setup');
    setOpenSteps((prev) => ({ ...prev, [key]: true }));
    if (inputId) {
      setTimeout(() => {
        document.getElementById(inputId)?.focus();
      }, 60);
    }
  };

  // A returning host picks up where they left off; their details stay on this device.
  useEffect(() => {
    const profile = getHostProfile();
    setUserName((prev) => prev || profile.name);
    setCreatorPhone((prev) => prev || profile.phone);
    setCreatorEmail((prev) => prev || profile.email);
    setHostedHunts(getHostedHunts());
    const adminKey = getSavedAdminKey();
    if (adminKey) setPrizeDraft((prev) => ({ ...prev, adminKey }));
  }, []);

  const handleHuntTypeChange = (type: 'geolocation' | 'proximity') => {
    setCurrentHuntType(type);
    setGeneratedUrl('');
    setCopyStatus('idle');
  };

  const copyToClipboard = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopyStatus('copied');
        pushToast('Hunt link copied to clipboard!', 'ok');
        setTimeout(() => setCopyStatus('idle'), 2000);
      } catch (err) {
        console.error('Failed to copy text:', err);
        setCopyStatus('error');
        pushToast('Could not copy automatically — select the link manually.', 'warn');
        setTimeout(() => setCopyStatus('idle'), 2000);
      }
    },
    [pushToast]
  );

  const generateLootLink = useCallback(async () => {
    setAttemptedSubmit(true);

    if (isHuntNameMissing || isUserNameMissing) {
      focusStep('details', isHuntNameMissing ? 'hunt-name' : 'user-name');
      pushToast(
        isHuntNameMissing ? 'Give your hunt a name first.' : 'Add your host name so players know who dropped it.',
        'warn'
      );
      return;
    }

    if (isContactIncomplete) {
      focusStep('contact', isPhoneMissing ? 'creator-phone' : 'creator-email');
      pushToast('Add both phone and email so winners can claim their prize.', 'warn');
      return;
    }

    let huntData: MapMarker[] | ProximityMarkerData[] = [];
    if (currentHuntType === 'geolocation') {
      huntData = mapComponentRef.current?.getMarkers() || [];
      if (huntData.length === 0) {
        setMobilePane('canvas');
        pushToast('Tap anywhere on the map to drop your first loot pin!', 'warn');
        return;
      }
    } else {
      huntData = proximityComponentRef.current?.getMarkers() || [];
      if (huntData.length === 0) {
        setMobilePane('canvas');
        pushToast('Tap inside the ring to hide your first loot!', 'warn');
        return;
      }
    }

    let prizeRequest: ReturnType<typeof buildPrizeRequest>;
    try {
      prizeRequest = buildPrizeRequest(prizeDraft, huntData, pinDrafts[currentHuntType]);
    } catch (error) {
      focusStep('prizes');
      pushToast((error as Error).message, 'warn');
      return;
    }
    const { pinMax, cardBrands, ...prizeFields } = prizeRequest;

    let startFields: ReturnType<typeof buildStartRequest>;
    try {
      startFields = buildStartRequest(startDraft);
    } catch (error) {
      focusStep('details');
      pushToast((error as Error).message, 'warn');
      return;
    }

    setIsLoading(true);
    setGeneratedUrl('');

    const creatorId = getHostProfile().id;

    try {
      const response = await fetch('/api/hunts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(prizeDraft.adminKey ? { 'X-Admin-Key': prizeDraft.adminKey } : {}),
        },
        body: JSON.stringify({
          name: huntName.trim() || null,
          type: currentHuntType,
          creatorId,
          creatorName: userName.trim() || 'Anonymous Creator',
          creatorPhone: creatorPhone.trim(),
          creatorEmail: creatorEmail.trim(),
          preferredContactMethod,
          pins: huntData.map((pin, i) => ({ ...pin, maxCollections: pinMax[i], cardBrand: cardBrands[i] })),
          ...prizeFields,
          ...startFields,
          hostNote,
          proximityRadiusFt: currentHuntType === 'proximity' ? proximityRadiusFt : null,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to create hunt');
      }

      const { huntId, hostToken } = await response.json();
      saveHostProfile({ name: userName.trim(), phone: creatorPhone.trim(), email: creatorEmail.trim() });
      rememberHostedHunt({
        id: huntId,
        name: huntName.trim(),
        createdAt: new Date().toISOString(),
        token: hostToken,
      });
      setHostedHunts(getHostedHunts());
      const fullUrl = `${window.location.origin}/hunt/${huntId}`;
      setGeneratedUrl(fullUrl);
      pushToast('Your hunt is live. Share the link or QR code.', 'ok');
    } catch (error) {
      console.error('Error generating loot link:', error);
      pushToast((error as Error).message || 'Could not publish hunt.', 'danger');
    } finally {
      setIsLoading(false);
    }
  }, [
    isHuntNameMissing,
    isUserNameMissing,
    isContactIncomplete,
    isPhoneMissing,
    currentHuntType,
    huntName,
    userName,
    creatorPhone,
    creatorEmail,
    preferredContactMethod,
    proximityRadiusFt,
    pushToast,
    prizeDraft,
    pinDrafts,
    startDraft,
    hostNote,
  ]);

  const shareHunt = useCallback(async () => {
    if (!generatedUrl) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: huntName ? `Join "${huntName}" on Loota!` : 'Join my Loota Hunt!',
          text: 'Jump into this real-world AR treasure hunt!',
          url: generatedUrl,
        });
        return;
      } catch (err) {
        console.error('Error sharing:', err);
      }
    }
    copyToClipboard(generatedUrl);
  }, [generatedUrl, huntName, copyToClipboard]);

  const updatePinDraft = (index: number, patch: Partial<PinPrizeDraft>) => {
    setPinDrafts((prev) => {
      const list = [...prev[currentHuntType]];
      for (let i = 0; i <= index; i++) list[i] ??= EMPTY_PIN_DRAFT;
      list[index] = { ...list[index], ...patch };
      return { ...prev, [currentHuntType]: list };
    });
  };

  // Drafts are positional, so they must follow pin removals.
  const dropPinDraft = (index: number) => {
    setPinDrafts((prev) => ({
      ...prev,
      [currentHuntType]: prev[currentHuntType].filter((_, i) => i !== index),
    }));
  };

  const undoLastPin = () => {
    dropPinDraft(activePinCount - 1);
    if (currentHuntType === 'geolocation') {
      mapComponentRef.current?.deleteLastPin();
    } else {
      proximityComponentRef.current?.deleteLastProximityMarker();
    }
  };

  const clearPins = () => {
    setPinDrafts((prev) => ({ ...prev, [currentHuntType]: [] }));
    if (currentHuntType === 'geolocation') {
      mapComponentRef.current?.clearAllPins();
    } else {
      proximityComponentRef.current?.clearAllProximityMarkers();
    }
    pushToast('Cleared all pins on canvas.', 'info');
  };

  const removePinAt = (idx: number) => {
    dropPinDraft(idx);
    if (currentHuntType === 'geolocation') {
      mapComponentRef.current?.removePinAt(idx);
    } else {
      proximityComponentRef.current?.removeMarkerAt(idx);
    }
  };

  const nextStep = !pinsDone
    ? {
        hint: currentHuntType === 'geolocation' ? 'Tap the map to hide your first loot' : 'Tap the ring to hide your first loot',
        label: '',
        go: () => {},
      }
    : !detailsDone
    ? {
        hint: `${activePinCount} ${activePinCount === 1 ? 'drop' : 'drops'} hidden`,
        label: 'Name your hunt',
        go: () => focusStep('details', isHuntNameMissing ? 'hunt-name' : 'user-name'),
      }
    : !contactDone
    ? {
        hint: 'Almost there',
        label: 'Add your contact',
        go: () => focusStep('contact', isPhoneMissing ? 'creator-phone' : 'creator-email'),
      }
    : null;

  return (
    <div className={`app app--locked ${mobilePane === 'canvas' ? 'app--canvas' : ''}`}>
      <TopBar reel current="/" />

      {/* Mobile-only quick switcher between Map/Radar and Setup */}
      <div className="mobile-view-switch" role="tablist" aria-label="Studio view">
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'canvas'}
          className={`btn btn--sm ${mobilePane === 'canvas' ? 'btn--gold' : 'btn--ghost'}`}
          onClick={() => setMobilePane('canvas')}
        >
          {currentHuntType === 'geolocation' ? <Icons.Map size={15} /> : <Icons.Proximity size={15} />}
          {currentHuntType === 'geolocation' ? 'Map' : 'Radar'} ({activePinCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobilePane === 'setup'}
          className={`btn btn--sm ${mobilePane === 'setup' ? 'btn--gold' : 'btn--ghost'}`}
          onClick={() => setMobilePane('setup')}
        >
          <Icons.Sliders size={15} />
          Setup ({readyStepsCount}/3)
        </button>
      </div>

      <div className="studio">
        {/* ---------------- Left Inspector Rail (Collapsible Steps) ---------------- */}
        <aside
          className={`inspector ${mobilePane === 'canvas' ? 'mobile-hidden' : ''}`}
          aria-label="Hunt setup"
        >
          <div className="inspector__top">
            <div className="inspector__top-row">
              <div>
                <p className="inspector__eyebrow">Field Drop Studio</p>
                <h1 className="inspector__title">Hide the Loot</h1>
              </div>
              <LootToken3D type={currentLootType} size="sm" />
            </div>

            <div className="readiness" title={`${readyStepsCount} of 3 things ready`}>
              <div className="readiness__track">
                <div className="readiness__fill" style={{ width: `${readinessPct}%` }} />
              </div>
              <span className="readiness__label">{readyStepsCount}/3 ready</span>
            </div>
          </div>

          <div className="inspector__scroll">
            {hostedHunts.length > 0 && (
              <details className="my-hunts" data-testid="my-hunts">
                <summary>
                  <Icons.Flag size={15} weight="fill" />
                  My hunts
                  <span className="dock__badge">{hostedHunts.length}</span>
                  <Icons.Caret size={15} className="my-hunts__caret" />
                </summary>
                <ul>
                  {hostedHunts.map((h) => (
                    <li key={h.id}>
                      <a href={`/hunt/${h.id}`}>
                        <span>{h.name || 'Untitled Hunt'}</span>
                        <time dateTime={h.createdAt}>
                          {new Date(h.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                        </time>
                      </a>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {/* STEP 1 — Mode & Loot */}
            <section className={`step-card ${openSteps.mode ? 'step-card--active' : ''}`}>
              <button
                type="button"
                className="step-card__head"
                onClick={() => toggleStep('mode')}
                aria-expanded={openSteps.mode}
              >
                <span className="step-card__num step-card__num--done">1</span>
                <span className="step-card__title-wrap">
                  <span className="step-card__title">Mode &amp; Loot</span>
                  <span className="step-card__summary">
                    {currentHuntType === 'geolocation' ? 'GPS Map' : `Proximity (${proximityRadiusFt}ft)`} ·{' '}
                    {currentLootType === 'giftCard' ? 'Gift Card' : 'Gold Coin'}
                  </span>
                </span>
                <Icons.Caret
                  size={16}
                  className={`step-card__chevron ${openSteps.mode ? 'step-card__chevron--open' : ''}`}
                />
              </button>

              {openSteps.mode && (
                <div className="step-card__body">
                  <div className="segmented" role="group" aria-label="Hunt format" style={{ marginTop: '0.55rem' }}>
                    <button
                      type="button"
                      className="segmented__opt"
                      aria-pressed={currentHuntType === 'geolocation'}
                      onClick={() => handleHuntTypeChange('geolocation')}
                    >
                      <Icons.Map size={16} />
                      GPS Map
                    </button>
                    <button
                      type="button"
                      className="segmented__opt"
                      aria-pressed={currentHuntType === 'proximity'}
                      onClick={() => handleHuntTypeChange('proximity')}
                    >
                      <Icons.Proximity size={16} />
                      Proximity
                    </button>
                  </div>

                  {currentHuntType === 'proximity' && (
                    <div className="radius-grid" role="group" aria-label="Proximity radius">
                      {PROXIMITY_RADIUS_OPTIONS.map((opt) => (
                        <button
                          key={opt.ft}
                          type="button"
                          className="radius-pill"
                          aria-pressed={proximityRadiusFt === opt.ft}
                          onClick={() => {
                            if (proximityMarkers.some((pin) => pin.distanceFt > opt.ft)) {
                              pushToast(`Remove loot beyond ${opt.ft}ft before reducing the radius.`, 'warn');
                              return;
                            }
                            setProximityRadiusFt(opt.ft);
                          }}
                        >
                          <span className="radius-pill__ft">{opt.ft}ft</span>
                          <span className="radius-pill__tag">{opt.sub}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="loot-picker" role="group" aria-label="Loot brush type">
                    <button
                      type="button"
                      className="loot-tile"
                      aria-pressed={currentLootType === 'coin'}
                      onClick={() => setCurrentLootType('coin')}
                    >
                      <span className="loot-tile__badge">POINTS</span>
                      <LootToken3D type="coin" size="md" />
                      <span className="loot-tile__name">Gold Coin</span>
                      <span className="loot-tile__desc">Collect the most to win</span>
                    </button>

                    <button
                      type="button"
                      className="loot-tile loot-tile--epic"
                      aria-pressed={currentLootType === 'giftCard'}
                      onClick={() => setCurrentLootType('giftCard')}
                    >
                      <span className="loot-tile__badge">PRIZE</span>
                      <LootToken3D type="giftCard" size="md" />
                      <span className="loot-tile__name">Gift Card</span>
                      <span className="loot-tile__desc">Can hold a real code</span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* STEP 2 — Hunt Details */}
            <section className={`step-card ${openSteps.details ? 'step-card--active' : ''}`}>
              <button
                type="button"
                className="step-card__head"
                onClick={() => toggleStep('details')}
                aria-expanded={openSteps.details}
              >
                <span className={`step-card__num ${detailsDone ? 'step-card__num--done' : ''}`}>
                  {detailsDone ? <Icons.Check size={14} weight="fill" /> : '2'}
                </span>
                <span className="step-card__title-wrap">
                  <span className="step-card__title">Hunt Identity</span>
                  <span className="step-card__summary">
                    {detailsDone ? `${huntName} · by ${userName}` : 'Name your quest & host tag'}
                  </span>
                </span>
                <Icons.Caret
                  size={16}
                  className={`step-card__chevron ${openSteps.details ? 'step-card__chevron--open' : ''}`}
                />
              </button>

              {openSteps.details && (
                <div className="step-card__body">
                  <div className="field">
                    <label className="field__label" htmlFor="hunt-name">
                      <span>
                        Hunt name <span className="field__req">*</span>
                      </span>
                    </label>
                    <input
                      id="hunt-name"
                      type="text"
                      value={huntName}
                      onChange={(e) => setHuntName(e.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, huntName: true }))}
                      placeholder="Central Park Sunset Cash Run"
                      className={`input ${showError('huntName', isHuntNameMissing) ? 'input--invalid' : ''}`}
                      maxLength={100}
                    />
                    {showError('huntName', isHuntNameMissing) && (
                      <p className="field__error">Give your treasure hunt an exciting name.</p>
                    )}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor="user-name">
                      <span>
                        Host name <span className="field__req">*</span>
                      </span>
                    </label>
                    <input
                      id="user-name"
                      type="text"
                      value={userName}
                      onChange={(e) => setUserName(e.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, userName: true }))}
                      placeholder="Your player tag"
                      className={`input ${showError('userName', isUserNameMissing) ? 'input--invalid' : ''}`}
                      maxLength={100}
                    />
                    {showError('userName', isUserNameMissing) && (
                      <p className="field__error">Shown to players joining your hunt.</p>
                    )}
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="host-note">Note to players (optional)</label>
                    <textarea id="host-note" className="input" rows={3} maxLength={1000}
                      placeholder="Stay in the yard. Winner picks dessert!"
                      value={hostNote} onChange={(e) => setHostNote(e.target.value)} />
                  </div>
                  <StartSetup draft={startDraft} onChange={setStartDraft} />
                </div>
              )}
            </section>

            {/* STEP 3 — Winner Contact (Smart Auto-Collapse) */}
            <section className={`step-card ${openSteps.contact ? 'step-card--active' : ''}`}>
              <button
                type="button"
                className="step-card__head"
                onClick={() => toggleStep('contact')}
                aria-expanded={openSteps.contact}
              >
                <span className={`step-card__num ${contactDone ? 'step-card__num--done' : ''}`}>
                  {contactDone ? <Icons.Check size={14} weight="fill" /> : '3'}
                </span>
                <span className="step-card__title-wrap">
                  <span className="step-card__title">Winner Contact</span>
                  <span className="step-card__summary">
                    {contactDone
                      ? `${preferredContactMethod === 'phone' ? creatorPhone : creatorEmail}`
                      : 'How winners reach you for prizes'}
                  </span>
                </span>
                <span className="step-card__status">
                  {contactDone ? (
                    <span className="badge badge--meadow">Saved</span>
                  ) : (
                    <span className="badge badge--gold">Required</span>
                  )}
                  <Icons.Caret
                    size={16}
                    className={`step-card__chevron ${openSteps.contact ? 'step-card__chevron--open' : ''}`}
                  />
                </span>
              </button>

              {openSteps.contact && (
                <div className="step-card__body">
                  <div className="field">
                    <label className="field__label" htmlFor="creator-phone">
                      <span>
                        Phone <span className="field__req">*</span>
                      </span>
                    </label>
                    <input
                      id="creator-phone"
                      type="tel"
                      value={creatorPhone}
                      onChange={(e) => setCreatorPhone(e.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, phone: true }))}
                      placeholder="(555) 123-4567"
                      className={`input ${showError('phone', isPhoneMissing) ? 'input--invalid' : ''}`}
                    />
                    {showError('phone', isPhoneMissing) && (
                      <p className="field__error">Required for SMS hunt &amp; winner alerts.</p>
                    )}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor="creator-email">
                      <span>
                        Email <span className="field__req">*</span>
                      </span>
                    </label>
                    <input
                      id="creator-email"
                      type="email"
                      value={creatorEmail}
                      onChange={(e) => setCreatorEmail(e.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, email: true }))}
                      placeholder="you@example.com"
                      className={`input ${showError('email', isEmailMissing) ? 'input--invalid' : ''}`}
                    />
                    {showError('email', isEmailMissing) && (
                      <p className="field__error">Required to receive your hunt link.</p>
                    )}
                  </div>

                  <div className="field">
                    <span className="field__label">Preferred winner contact</span>
                    <div className="radio-row">
                      <button
                        type="button"
                        className="radio-chip"
                        aria-pressed={preferredContactMethod === 'phone'}
                        onClick={() => setPreferredContactMethod('phone')}
                      >
                        <Icons.Phone size={14} />
                        Phone
                      </button>
                      <button
                        type="button"
                        className="radio-chip"
                        aria-pressed={preferredContactMethod === 'email'}
                        onClick={() => setPreferredContactMethod('email')}
                      >
                        <Icons.Email size={14} />
                        Email
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* STEP 4 — Prizes & Limits (optional) */}
            <section className={`step-card ${openSteps.prizes ? 'step-card--active' : ''}`}>
              <button
                type="button"
                className="step-card__head"
                onClick={() => toggleStep('prizes')}
                aria-expanded={openSteps.prizes}
              >
                <span className={`step-card__num ${prizeDraft.tier !== 'FOR_FUN' ? 'step-card__num--done' : ''}`}>4</span>
                <span className="step-card__title-wrap">
                  <span className="step-card__title">Prizes &amp; Limits</span>
                  <span className="step-card__summary">
                    {prizeDraft.tier === 'FOR_FUN' ? 'For fun · no prize' : 'Gift card prize'}
                  </span>
                </span>
                <span className="step-card__status">
                  <span className="badge badge--muted">Optional</span>
                  <Icons.Caret
                    size={16}
                    className={`step-card__chevron ${openSteps.prizes ? 'step-card__chevron--open' : ''}`}
                  />
                </span>
              </button>
              {openSteps.prizes && (
                <div className="step-card__body">
                  <PrizeSetup
                    draft={prizeDraft}
                    onChange={(patch) => setPrizeDraft((prev) => ({ ...prev, ...patch }))}
                    pins={currentHuntType === 'geolocation' ? mapMarkers : proximityMarkers}
                    pinDrafts={pinDrafts[currentHuntType]}
                    onPinChange={updatePinDraft}
                  />
                </div>
              )}
            </section>
          </div>

          {/* Sticky Publish Footer */}
          <div className="actionbar">
            {(readyStepsCount < 3 || hasEmptyGiftCards) && (
              <div className="todo-chips" aria-label="Remaining steps">
                {!pinsDone && (
                  <button
                    type="button"
                    className="todo-chip"
                    onClick={() => {
                      setMobilePane('canvas');
                      pushToast(
                        currentHuntType === 'geolocation'
                          ? 'Tap anywhere on the map to drop loot!'
                          : 'Tap inside the green ring to drop loot!',
                        'info'
                      );
                    }}
                  >
                    <Icons.Pin size={12} weight="fill" />
                    Drop 1+ pin
                  </button>
                )}
                {!detailsDone && (
                  <button
                    type="button"
                    className="todo-chip"
                    onClick={() => focusStep('details', isHuntNameMissing ? 'hunt-name' : 'user-name')}
                  >
                    <Icons.Sparkle size={12} weight="fill" />
                    {isHuntNameMissing ? 'Name hunt' : 'Add host name'}
                  </button>
                )}
                {!contactDone && (
                  <button
                    type="button"
                    className="todo-chip"
                    onClick={() => focusStep('contact', isPhoneMissing ? 'creator-phone' : 'creator-email')}
                  >
                    <Icons.Phone size={12} weight="fill" />
                    Add contact
                  </button>
                )}
                {hasEmptyGiftCards && (
                  <button type="button" className="todo-chip todo-chip--epic" onClick={() => focusStep('prizes')}>
                    <Icons.Gift size={12} weight="fill" />
                    Gift cards are empty: add codes?
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              className="btn btn--primary btn--lg btn--block"
              onClick={generateLootLink}
              disabled={isLoading}
            >
              {isLoading ? (
                <>
                  <span className="spinner" style={{ width: 16, height: 16, borderTopColor: '#FFFDF8' }} />
                  Publishing…
                </>
              ) : (
                <>
                  <Icons.Lightning size={19} weight="fill" />
                  Drop Hunt Live
                </>
              )}
            </button>
          </div>
        </aside>

        {/* ---------------- Full-Bleed Interactive Field Canvas ---------------- */}
        <section
          className={`canvas ${mobilePane === 'setup' ? 'mobile-hidden' : ''}`}
          aria-label="Loot placement canvas"
        >
          {/* Floating Top HUD */}
          <div className="canvas__bar">
            <div className="hud canvas__count">
              <Icons.Pin size={16} weight="fill" style={{ color: 'var(--blaze)' }} />
              <span className="hud__count">{activePinCount}</span>
              <span>{activePinCount === 1 ? 'drop' : 'drops'}</span>
              <span className="hud__sep" />
              <span className="hud__hint">
                {currentHuntType === 'geolocation'
                  ? 'Click map to drop · Drag pins to fine-tune'
                  : `Click inside the ${proximityRadiusFt}ft ring`}
              </span>
            </div>

            {/* Instant Canvas Loot Brush Toggle */}
            <div className="brush-pill" role="group" aria-label="Active loot brush">
              <button
                type="button"
                className="brush-pill__btn brush-pill__btn--coin"
                aria-pressed={currentLootType === 'coin'}
                onClick={() => setCurrentLootType('coin')}
              >
                <Icons.Coin size={15} weight="fill" style={{ color: 'var(--gold-dark)' }} />
                Coin
              </button>
              <button
                type="button"
                className="brush-pill__btn brush-pill__btn--gift"
                aria-pressed={currentLootType === 'giftCard'}
                onClick={() => setCurrentLootType('giftCard')}
              >
                <Icons.Gift size={15} weight="fill" style={{ color: 'var(--epic-dark)' }} />
                Gift Card
              </button>
            </div>

            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
              {currentHuntType === 'geolocation' && (
                <>
                  <div className="brush-pill" role="group" aria-label="Map layer view">
                    <button
                      type="button"
                      className="brush-pill__btn brush-pill__btn--map"
                      aria-pressed={mapView === 'roadmap'}
                      onClick={() => setMapView('roadmap')}
                      title="Street map with building outlines"
                    >
                      <Icons.Map size={15} weight="fill" />
                      <span className="canvas__label">Map</span>
                    </button>
                    <button
                      type="button"
                      className="brush-pill__btn brush-pill__btn--sat"
                      aria-pressed={mapView === 'satellite'}
                      onClick={() => setMapView('satellite')}
                      title="Aerial satellite view with street labels"
                    >
                      <Icons.Satellite size={15} weight="fill" />
                      <span className="canvas__label">Satellite</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn--subtle btn--sm"
                    disabled={isLocatingGps}
                    onClick={async () => {
                      if (!mapComponentRef.current || isLocatingGps) return;
                      setIsLocatingGps(true);
                      try {
                        const ok = await mapComponentRef.current.recenterToUser();
                        if (ok) {
                          pushToast('Centered on your current GPS location!', 'ok');
                        }
                      } finally {
                        setIsLocatingGps(false);
                      }
                    }}
                    title="Jump to my current GPS location"
                    data-testid="studio-my-gps-btn"
                  >
                    {isLocatingGps ? (
                      <>
                        <span className="spinner" style={{ width: 13, height: 13 }} />
                        <span className="canvas__label">Locating…</span>
                      </>
                    ) : (
                      <>
                        <Icons.Locate size={15} weight="fill" style={{ color: 'var(--sky)' }} />
                        <span className="canvas__label">My GPS</span>
                      </>
                    )}
                  </button>
                </>
              )}
              {activePinCount > 0 && (
                <button
                  type="button"
                  className="btn btn--subtle btn--sm"
                  onClick={undoLastPin}
                  title="Undo last placed pin"
                >
                  <Icons.Undo size={15} />
                  <span className="canvas__label">Undo</span>
                </button>
              )}
            </div>
          </div>

          {/* Interactive Stage */}
          {currentHuntType === 'geolocation' ? (
            <div className="canvas__stage">
              <MapComponent
                ref={mapComponentRef}
                initialMarkers={mapMarkers}
                onMarkersChange={setMapMarkers}
                currentLootType={currentLootType}
                mapView={mapView}
                onLocationError={(msg) => pushToast(msg, 'warn')}
              />
            </div>
          ) : (
            <div className="canvas__stage">
              <div className="canvas__proximity-frame">
                <ProximityComponent
                  ref={proximityComponentRef}
                  initialMarkers={proximityMarkers}
                  currentLootType={currentLootType}
                  proximityRadiusFt={proximityRadiusFt}
                  onMarkersChange={setProximityMarkers}
                  onOutOfBounds={(r) =>
                    pushToast(`Tap inside the ${r}ft ring to drop loot.`, 'warn')
                  }
                />
              </div>
            </div>
          )}

          {/* Collapsible loot list, shared by the map and the radar */}
          <div className="dock">
            <div
              className="dock__head"
              onClick={() => setDockOpen((o) => !o)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setDockOpen((o) => !o);
                }
              }}
              aria-expanded={dockOpen}
            >
              <Icons.Treasure size={16} weight="fill" style={{ color: 'var(--gold-dark)' }} />
              <span className="dock__title">Loot Stash</span>
              <span className="dock__badge">{activePinCount}</span>
              <span className="dock__toggle" aria-hidden="true">
                <Icons.Caret
                  size={15}
                  style={{
                    transform: dockOpen ? 'none' : 'rotate(180deg)',
                    transition: 'transform 0.2s',
                  }}
                />
              </span>
            </div>

            {dockOpen && (
              <>
                <div className="dock__body">
                  {activePinCount === 0 ? (
                    <div className="empty" style={{ padding: '1.1rem 0.75rem' }}>
                      <span className="empty__icon" style={{ width: 36, height: 36 }}>
                        <Icons.Target size={18} />
                      </span>
                      <span className="empty__title" style={{ fontSize: '0.86rem' }}>
                        No loot placed yet
                      </span>
                      <span className="empty__text" style={{ fontSize: '0.73rem' }}>
                        {currentHuntType === 'geolocation'
                          ? 'Click anywhere on the map to hide your first coin or gift card.'
                          : 'Click inside the radar dish to place loot relative to players.'}
                      </span>
                    </div>
                  ) : currentHuntType === 'geolocation' ? (
                    mapMarkers.map((marker, index) => {
                      const isGift = marker.objectType === 'giftCard';
                      return (
                        <div key={index} className="manifest-row">
                          <span
                            className={`manifest-row__idx ${isGift ? 'manifest-row__idx--gift' : ''}`}
                          >
                            {index + 1}
                          </span>
                          <span className="manifest-row__main">
                            <span className="manifest-row__coord">{isGift ? 'Gift Card' : 'Gold Coin'}</span>
                            <span className="manifest-row__sub">
                              {marker.lat.toFixed(5)}, {marker.lng.toFixed(5)}
                            </span>
                          </span>
                          {isGift ? (
                            <Icons.Gift size={15} weight="fill" style={{ color: 'var(--epic-dark)' }} />
                          ) : (
                            <Icons.Coin size={15} weight="fill" style={{ color: 'var(--gold-dark)' }} />
                          )}
                          <button
                            type="button"
                            className="manifest-row__del"
                            onClick={() => removePinAt(index)}
                            aria-label={`Remove pin ${index + 1}`}
                            title="Remove pin"
                          >
                            <Icons.Trash size={14} />
                          </button>
                        </div>
                      );
                    })
                  ) : (
                    proximityMarkers.map((marker, index) => {
                      const isGift = marker.objectType === 'giftCard';
                      return (
                        <div key={index} className="manifest-row">
                          <span
                            className={`manifest-row__idx ${isGift ? 'manifest-row__idx--gift' : ''}`}
                          >
                            {index + 1}
                          </span>
                          <span className="manifest-row__main">
                            <span className="manifest-row__coord">{isGift ? 'Gift Card' : 'Gold Coin'}</span>
                            <span className="manifest-row__sub">
                              {marker.distanceFt.toFixed(1)}ft · {marker.directionStr}
                            </span>
                          </span>
                          {isGift ? (
                            <Icons.Gift size={15} weight="fill" style={{ color: 'var(--epic-dark)' }} />
                          ) : (
                            <Icons.Coin size={15} weight="fill" style={{ color: 'var(--gold-dark)' }} />
                          )}
                          <button
                            type="button"
                            className="manifest-row__del"
                            onClick={() => removePinAt(index)}
                            aria-label={`Remove marker ${index + 1}`}
                            title="Remove marker"
                          >
                            <Icons.Trash size={14} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {activePinCount > 0 && (
                  <div className="dock__foot">
                    <button type="button" className="btn btn--subtle btn--xs btn--block" onClick={undoLastPin}>
                      <Icons.Undo size={13} />
                      Undo last
                    </button>
                    <button type="button" className="btn btn--danger btn--xs btn--block" onClick={clearPins}>
                      <Icons.Trash size={13} />
                      Clear all
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Phones only: one button that always leads to the next thing to do */}
          <div className="next-bar">
            {nextStep ? (
              <>
                <span className="next-bar__hint">{nextStep.hint}</span>
                {nextStep.label && (
                  <button type="button" className="btn btn--gold" onClick={nextStep.go}>
                    {nextStep.label}
                    <Icons.CaretRight size={15} />
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="btn btn--primary btn--lg btn--block"
                onClick={generateLootLink}
                disabled={isLoading}
              >
                <Icons.Lightning size={19} weight="fill" />
                {isLoading ? 'Publishing…' : 'Drop Hunt Live'}
              </button>
            )}
          </div>
        </section>
      </div>

      {/* ---------------- Celebratory Hunt Launch Modal with Scannable QR ---------------- */}
      {generatedUrl && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Hunt published"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setGeneratedUrl('');
              setCopyStatus('idle');
            }
          }}
        >
          <div className="modal-card">
            <div className="launch__hero">
              <div className="confetti-burst" aria-hidden="true">
                {CONFETTI_PIECES.map((c, i) => (
                  <span
                    key={i}
                    className="confetti-piece"
                    style={{ left: c.left, background: c.color, animationDelay: c.delay }}
                  />
                ))}
              </div>
              <LootToken3D type={currentLootType} size="lg" />
              <h2 className="launch__title">
                {startDraft.mode === 'now' ? 'Your Hunt is Live!' : 'Your Hunt is Ready!'}
              </h2>
              <p className="launch__sub">
                {huntName ? `"${huntName}"` : 'Your hunt'} has {activePinCount}{' '}
                {activePinCount === 1 ? 'loot drop' : 'loot drops'} hidden.{' '}
                {startDraft.mode === 'manual'
                  ? 'Open the hunt page and press Commence Looting when everyone is ready.'
                  : 'Send the link to your players.'}
              </p>
            </div>

            <div className="launch__body">
              <div className="launch__grid">
                <div className="qr-pass__frame">
                  <QRCodeSvg value={generatedUrl} size={132} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', minWidth: 0 }}>
                  <span className="badge badge--meadow" style={{ alignSelf: 'flex-start' }}>
                    <Icons.Qr size={13} />
                    Scan to join
                  </span>
                  <p style={{ margin: 0, fontSize: '0.82rem', fontWeight: 600, color: 'var(--ink-2)' }}>
                    Players point their phone camera here. No app needed.
                  </p>
                </div>
              </div>

              <div className="linkbox">
                <Icons.Share size={15} style={{ color: 'var(--ink-3)', flexShrink: 0 }} />
                <a
                  href={generatedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="linkbox__url"
                >
                  {generatedUrl}
                </a>
                <button
                  type="button"
                  className="btn btn--subtle btn--xs"
                  onClick={() => copyToClipboard(generatedUrl)}
                >
                  {copyStatus === 'copied' ? (
                    <>
                      <Icons.Check size={13} weight="fill" style={{ color: 'var(--meadow-dark)' }} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Icons.Copy size={13} />
                      Copy
                    </>
                  )}
                </button>
              </div>

              <div className="launch__actions">
                <button type="button" className="btn btn--primary" onClick={shareHunt}>
                  <Icons.Share size={16} />
                  Share with Players
                </button>
                <a
                  className="btn btn--gold"
                  href={generatedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icons.External size={16} />
                  Open Hunt Page
                </a>
              </div>

              <div style={{ textAlign: 'center' }}>
                <button
                  type="button"
                  className="btn btn--ghost btn--xs"
                  onClick={() => {
                    setGeneratedUrl('');
                    setCopyStatus('idle');
                  }}
                >
                  Keep editing in studio
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
