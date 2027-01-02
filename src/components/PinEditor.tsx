'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import MapComponent, { MapComponentRef, MapMarker } from './MapComponent';
import { CardCodeFields } from './CardCodeFields';
import { CardBrandSelect } from './CardBrandSelect';
import { hostHeaders } from '@/lib/hostIdentity';
import ProximityComponent, { ProximityComponentRef, ProximityMarkerData } from './ProximityComponent';

interface CardFields {
  cardBrand?: string | null;
  prizeTitle?: string;
  codeCount?: number;
  /** New codes typed by the host, one per line. */
  newCodes?: string;
}

type EditorPin = Partial<MapMarker> & Partial<ProximityMarkerData> & CardFields & { hasPrize?: boolean; maxCollections?: number | null };

interface GrandPrize {
  title: string;
  cardBrand: string | null;
  codeCount: number;
  newCodes?: string;
}

const codeLines = (value?: string) => value?.split('\n').filter((line) => line.trim());

interface Loaded {
  type: 'geolocation' | 'proximity';
  proximityRadiusFt: number | null;
  pins: EditorPin[];
  prizeTier: string;
  grandPrize: GrandPrize | null;
  hideCardBrands: boolean;
}

/** Host-only, before the hunt starts: move, add or remove pins. */
export function PinEditor({ huntId, onClose }: { huntId: string; onClose: (saved: boolean) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pins, setPins] = useState<EditorPin[]>([]);
  // Keyed by pin id: the map and radar rebuild pin objects and would drop these.
  const [cards, setCards] = useState<Record<string, CardFields>>({});
  const [grand, setGrand] = useState<GrandPrize | null>(null);
  const [hideBrands, setHideBrands] = useState(false);
  const [moving, setMoving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mapRef = useRef<MapComponentRef>(null);
  const radarRef = useRef<ProximityComponentRef>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/hunts/${huntId}/pins`, { headers: hostHeaders(huntId) });
      const data = await res.json();
      if (!res.ok) return setError(data.error || 'Could not load pins');
      setLoaded(data);
      setPins(data.pins);
      setGrand(data.grandPrize);
      setHideBrands(data.hideCardBrands);
      setCards(
        Object.fromEntries(
          (data.pins as EditorPin[])
            .filter((pin) => pin.objectType === 'giftCard')
            .map(({ id, cardBrand, prizeTitle, codeCount }) => [id, { cardBrand, prizeTitle, codeCount }])
        )
      );
    })();
  }, [huntId]);

  const onRadarChange = useCallback(
    (next: ProximityMarkerData[]) => {
      // While moving a pin, the next tap supplies its new position instead of a new pin.
      if (moving !== null && next.length === pins.length + 1) {
        const { distanceFt, directionStr, x, y } = next[next.length - 1];
        const moved = pins.map((pin, i) => (i === moving ? { ...pin, distanceFt, directionStr, x, y } : pin));
        setMoving(null);
        setPins(moved);
        radarRef.current?.setProximityMarkers(moved as ProximityMarkerData[]);
        return;
      }
      setPins(next);
    },
    [moving, pins]
  );

  const remove = (index: number) => {
    setMoving(null);
    mapRef.current?.removePinAt(index);
    radarRef.current?.removeMarkerAt(index);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/hunts/${huntId}/pins`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...hostHeaders(huntId) },
      body: JSON.stringify({
        pins: pins.map((pin) => {
          const card = pin.id ? cards[pin.id] : undefined;
          if (!card) return pin;
          return {
            ...pin,
            cardBrand: card.cardBrand ?? null,
            prizeTitle: card.prizeTitle,
            codes: codeLines(card.newCodes),
          };
        }),
        hideCardBrands: hideBrands,
        grandPrize: grand && {
          cardBrand: grand.cardBrand,
          prizeTitle: grand.title,
          codes: codeLines(grand.newCodes),
        },
      }),
    });
    setSaving(false);
    if (!res.ok) return setError((await res.json()).error || 'Could not save pins');
    onClose(true);
  };

  const isMap = loaded?.type === 'geolocation';
  const takesCodes = loaded !== null && loaded.prizeTier !== 'FOR_FUN';
  const editCard = (id: string, patch: CardFields) =>
    setCards((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  const cardForm = (
    name: string,
    card: CardFields,
    onEdit: (patch: CardFields) => void,
    max = 1
  ) => (
    <div style={{ flexBasis: '100%', display: 'grid', gap: 6 }}>
      <CardBrandSelect label={`${name} card brand`} value={card.cardBrand ?? ''}
        onChange={(cardBrand) => onEdit({ cardBrand })} />
      {takesCodes && (
        <>
          <input aria-label={`${name} prize title`} className="input" placeholder="Prize title"
            value={card.prizeTitle ?? ''} onChange={(e) => onEdit({ prizeTitle: e.target.value })} />
          {!!card.codeCount && (
            <span style={{ fontSize: 12 }}>
              {card.codeCount} card(s) saved. Type to replace, or leave blank to keep.
            </span>
          )}
          <CardCodeFields label={`${name} new codes`} name={name} max={max} value={card.newCodes ?? ''}
            onChange={(newCodes) => onEdit({ newCodes })} />
        </>
      )}
    </div>
  );

  return (
    <div role="dialog" aria-label="Edit pins" data-testid="pin-editor"
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--surface, #fffdf8)', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: 10 }}>
        <span style={{ flex: 1, minWidth: 200, fontWeight: 700, fontSize: 14 }}>
          {isMap ? 'Drag a pin to move it. Tap the map to add a coin.' : 'Tap Move, then tap the radar. Tap the radar to add a coin.'}
        </span>
        <button type="button" className="btn btn--subtle btn--sm" onClick={() => onClose(false)}>Cancel</button>
        <button type="button" className="btn btn--primary btn--sm" disabled={!loaded || !pins.length || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save Pins'}
        </button>
      </div>
      {error && <p role="alert" style={{ margin: 0, padding: '0 10px 8px', fontWeight: 700 }}>{error}</p>}

      <div style={{ flex: '1 0 auto', minHeight: isMap ? '50vh' : undefined, position: 'relative', display: 'grid', placeItems: isMap ? 'stretch' : 'center' }}>
        {loaded && isMap && (
          <MapComponent ref={mapRef} initialMarkers={loaded.pins as MapMarker[]} onMarkersChange={setPins} />
        )}
        {loaded && !isMap && (
          <ProximityComponent ref={radarRef} initialMarkers={loaded.pins as ProximityMarkerData[]}
            proximityRadiusFt={loaded.proximityRadiusFt ?? 100} onMarkersChange={onRadarChange} />
        )}
      </div>

      <ul style={{ listStyle: 'none', margin: 0, padding: 10, display: 'grid', gap: 6 }}>
        {(grand || Object.keys(cards).length > 0) && (
          <li>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={hideBrands} onChange={(e) => setHideBrands(e.target.checked)} />
              Keep card types a surprise (players just see &ldquo;Gift Card&rdquo;)
            </label>
          </li>
        )}
        {pins.map((pin, i) => (
          <li key={pin.id ?? `new-${i}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: 1, fontSize: 13 }}>
              #{i + 1} {pin.objectType === 'giftCard' ? 'Gift card' : 'Coin'}
              {!isMap && ` · ${pin.distanceFt}ft ${pin.directionStr}`}
              {pin.hasPrize && ' · holds a prize code'}
            </span>
            {!isMap && (
              <button type="button" className="btn btn--subtle btn--xs" aria-pressed={moving === i}
                onClick={() => setMoving(moving === i ? null : i)}>
                {moving === i ? 'Tap radar…' : 'Move'}
              </button>
            )}
            <button type="button" className="btn btn--subtle btn--xs" disabled={pin.hasPrize}
              aria-label={`Remove pin ${i + 1}`} onClick={() => remove(i)}>
              Remove
            </button>
            {pin.id && cards[pin.id] && cardForm(`Pin ${i + 1}`, cards[pin.id], (patch) => editCard(pin.id!, patch),
              loaded?.pins.find((p) => p.id === pin.id)?.maxCollections ?? 1000)}
          </li>
        ))}
        {grand && (
          <li style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <span style={{ flexBasis: '100%', fontSize: 13 }}>Grand prize (most coins)</span>
            {cardForm(
              'Grand prize',
              { cardBrand: grand.cardBrand, prizeTitle: grand.title, codeCount: grand.codeCount, newCodes: grand.newCodes },
              ({ prizeTitle, ...patch }) =>
                setGrand({ ...grand, ...patch, cardBrand: patch.cardBrand ?? grand.cardBrand, title: prizeTitle ?? grand.title })
            )}
          </li>
        )}
      </ul>
    </div>
  );
}
