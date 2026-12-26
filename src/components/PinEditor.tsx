'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import MapComponent, { MapComponentRef, MapMarker } from './MapComponent';
import ProximityComponent, { ProximityComponentRef, ProximityMarkerData } from './ProximityComponent';

type EditorPin = Partial<MapMarker> & Partial<ProximityMarkerData> & { hasPrize?: boolean };

interface Loaded {
  type: 'geolocation' | 'proximity';
  proximityRadiusFt: number | null;
  pins: EditorPin[];
}

/** Host-only, before the hunt starts: move, add or remove pins. */
export function PinEditor({ huntId, adminKey, onClose }: { huntId: string; adminKey: string; onClose: (saved: boolean) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pins, setPins] = useState<EditorPin[]>([]);
  const [moving, setMoving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mapRef = useRef<MapComponentRef>(null);
  const radarRef = useRef<ProximityComponentRef>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/hunts/${huntId}/pins`, { headers: { 'X-Admin-Key': adminKey } });
      const data = await res.json();
      if (!res.ok) return setError(data.error || 'Could not load pins');
      setLoaded(data);
      setPins(data.pins);
    })();
  }, [huntId, adminKey]);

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
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': adminKey },
      body: JSON.stringify({ pins }),
    });
    setSaving(false);
    if (!res.ok) return setError((await res.json()).error || 'Could not save pins');
    onClose(true);
  };

  const isMap = loaded?.type === 'geolocation';

  return (
    <div role="dialog" aria-label="Edit pins" data-testid="pin-editor"
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--surface, #fffdf8)', display: 'flex', flexDirection: 'column' }}>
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

      <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'grid', placeItems: isMap ? 'stretch' : 'center' }}>
        {loaded && isMap && (
          <MapComponent ref={mapRef} initialMarkers={loaded.pins as MapMarker[]} onMarkersChange={setPins} />
        )}
        {loaded && !isMap && (
          <ProximityComponent ref={radarRef} initialMarkers={loaded.pins as ProximityMarkerData[]}
            proximityRadiusFt={loaded.proximityRadiusFt ?? 100} onMarkersChange={onRadarChange} />
        )}
      </div>

      <ul style={{ listStyle: 'none', margin: 0, padding: 10, maxHeight: '30vh', overflowY: 'auto', display: 'grid', gap: 6 }}>
        {pins.map((pin, i) => (
          <li key={pin.id ?? `new-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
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
          </li>
        ))}
      </ul>
    </div>
  );
}
