'use client';

import React, { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef } from 'react';
import Script from 'next/script';
import { useTheme } from './ThemeToggle';
import { getTheme } from '@/lib/theme';

declare global {
  interface Window {
    google: typeof google;
  }
}

export interface MapMarker {
  lat: number;
  lng: number;
  id?: string;
  isCollected?: boolean;
  title?: string;
  description?: string;
  objectType?: string;
}

export interface MapComponentRef {
  getMarkers: () => MapMarker[];
  addMarkers: (markers: MapMarker[]) => void;
  setMarkers: (markers: MapMarker[]) => void;
  removePinAt: (index: number) => void;
  deleteLastPin: () => void;
  clearAllPins: () => void;
  highlightPin: (pinId: string) => void;
  showInfoWindow: (pinId: string, title: string, description: string) => void;
  recenterToUser: () => Promise<boolean>;
  fitAllPins: () => void;
}

interface MapComponentProps {
  initialMarkers?: MapMarker[];
  onMarkersChange?: (markers: MapMarker[]) => void;
  focusOnMarkers?: boolean;
  currentLootType?: string;
  mapView?: 'roadmap' | 'satellite';
  onPinSelect?: (pinId: string | null) => void;
  onLocationError?: (message: string) => void;
}

const GOOGLE_MAPS_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || '';

const LIGHT_MAP = {
  ground: '#e6f0ff', halo: '#ffffff', text: '#36446f', place: '#14204a',
  park: '#a5e88c', parkText: '#0b6e38', natural: '#cdf3d3',
  building: '#c7d7f5', buildingEdge: '#6f86bd',
  road: '#ffffff', roadEdge: '#b9ccee', roadText: '#4b5b88',
  highway: '#ffd447', highwayEdge: '#e0a100', highwayText: '#6e4700',
  transit: '#b4c4e6', water: '#5fbcff', waterText: '#0d4391',
};

const DARK_MAP: typeof LIGHT_MAP = {
  ground: '#16204c', halo: '#0d1433', text: '#c6d0f2', place: '#f3f6ff',
  park: '#17513f', parkText: '#6de9a6', natural: '#17403f',
  building: '#25326e', buildingEdge: '#5566b3',
  road: '#40519b', roadEdge: '#0d1433', roadText: '#dbe3ff',
  highway: '#a87c10', highwayEdge: '#0d1433', highwayText: '#ffe07f',
  transit: '#33417f', water: '#0c4a9e', waterText: '#95c4ff',
};

// Bright basemap with house and building footprints for accurate pin drops.
const buildMapStyle = (c: typeof LIGHT_MAP): google.maps.MapTypeStyle[] => [
  { elementType: 'geometry', stylers: [{ color: c.ground }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: c.halo }, { weight: 3 }] },
  { elementType: 'labels.text.fill', stylers: [{ color: c.text }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: c.place }] },
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: c.park }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: c.parkText }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: c.natural }] },
  // Explicit house & building footprints + outlines (visible at neighborhood zoom levels)
  { featureType: 'landscape.man_made', elementType: 'geometry.fill', stylers: [{ visibility: 'on' }, { color: c.building }] },
  {
    featureType: 'landscape.man_made',
    elementType: 'geometry.stroke',
    stylers: [{ visibility: 'on' }, { color: c.buildingEdge }, { weight: 1.6 }],
  },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: c.road }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: c.roadEdge }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: c.roadText }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: c.highway }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: c.highwayEdge }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: c.highwayText }] },
  { featureType: 'transit', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: c.transit }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: c.water }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: c.waterText }] },
];

const MAP_STYLES = { light: buildMapStyle(LIGHT_MAP), dark: buildMapStyle(DARK_MAP) };

const MapComponent = forwardRef<MapComponentRef, MapComponentProps>((
  {
    initialMarkers = [],
    onMarkersChange,
    focusOnMarkers = false,
    currentLootType = 'coin',
    mapView = 'roadmap',
    onPinSelect,
    onLocationError,
  },
  ref
) => {
  const theme = useTheme();
  const mapRef = useRef<google.maps.Map | null>(null);
  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const userLocationMarkerRef = useRef<google.maps.Marker | null>(null);
  const userAccuracyCircleRef = useRef<google.maps.Circle | null>(null);
  const pendingUserCenterRef = useRef<{ lat: number; lng: number; accuracy?: number } | null>(null);
  const [markerData, setMarkerData] = useState<MapMarker[]>(initialMarkers);
  const currentGoogleMarkers = useRef<google.maps.Marker[]>([]);
  const markerPinMap = useRef<Map<string, google.maps.Marker>>(new Map());
  const [highlightedPinId, setHighlightedPinId] = useState<string | null>(null);
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const containerResizeTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentLootTypeRef = useRef<string>(currentLootType);
  const mapViewRef = useRef<'roadmap' | 'satellite'>(mapView);
  const hasAutoFittedRef = useRef(false);

  useEffect(() => {
    currentLootTypeRef.current = currentLootType;
  }, [currentLootType]);

  // Switch cleanly between Sunlit Map (with building outlines) and Satellite Hybrid without losing pins
  useEffect(() => {
    mapViewRef.current = mapView;
    if (!mapRef.current || !window.google?.maps) return;
    const targetType =
      mapView === 'satellite'
        ? window.google.maps.MapTypeId.HYBRID
        : window.google.maps.MapTypeId.ROADMAP;
    mapRef.current.setMapTypeId(targetType);
    mapRef.current.setOptions({
      styles: mapView === 'satellite' ? null : MAP_STYLES[theme],
      tilt: 0,
    });
  }, [mapView, theme]);

  const createPinIcon = useCallback((isCollected: boolean, isHighlighted: boolean, objectType?: string) => {
    const isGift = objectType === 'giftCard';
    const fillColor = isCollected
      ? '#12B25A' // Meadow Emerald for claimed
      : isGift
        ? '#8B5CF6' // Epic Purple for gift cards
        : '#FFC21A'; // Treasure Gold for coins

    const defaultStroke = mapView === 'satellite' || theme === 'dark' ? '#FFFFFF' : '#14204A';
    const strokeColor = isHighlighted ? '#FF5428' : defaultStroke;
    const strokeWeight = isHighlighted ? 4 : 2.5;
    const mult = isHighlighted ? 1.25 : 1;

    if (isGift) {
      const w = 22 * mult;
      const h = 15 * mult;
      const r = 3.2 * mult;
      const path = `
        M ${-w / 2 + r} ${-h / 2}
        h ${w - 2 * r}
        a ${r} ${r} 0 0 1 ${r} ${r}
        v ${h - 2 * r}
        a ${r} ${r} 0 0 1 ${-r} ${r}
        h ${-(w - 2 * r)}
        a ${r} ${r} 0 0 1 ${-r} ${-r}
        v ${-(h - 2 * r)}
        a ${r} ${r} 0 0 1 ${r} ${-r}
        z
      `.replace(/\s+/g, ' ').trim();

      return {
        path,
        fillColor,
        fillOpacity: 1,
        strokeColor,
        strokeWeight,
        scale: 1,
        anchor: new google.maps.Point(0, 0),
      };
    }

    return {
      path: google.maps.SymbolPath.CIRCLE,
      fillColor,
      fillOpacity: 1,
      strokeColor,
      strokeWeight,
      scale: 10.5 * mult,
      anchor: new google.maps.Point(0, 0),
    };
  }, [mapView, theme]);

  const fitMapToMarkers = useCallback((markers: MapMarker[]) => {
    if (!mapRef.current || !window.google || markers.length === 0) return;

    const bounds = new window.google.maps.LatLngBounds();
    markers.forEach((marker) => {
      bounds.extend(new window.google.maps.LatLng(marker.lat, marker.lng));
    });

    mapRef.current.fitBounds(bounds, { top: 72, right: 48, bottom: 72, left: 48 });

    window.google.maps.event.addListenerOnce(mapRef.current, 'bounds_changed', () => {
      const zoom = mapRef.current?.getZoom();
      if (zoom && zoom > 18) {
        mapRef.current?.setZoom(18);
      }
    });
  }, []);

  const addMarker = useCallback((location: google.maps.LatLng) => {
    const lootType = currentLootTypeRef.current;
    setMarkerData((prevData) => [
      ...prevData,
      { lat: location.lat(), lng: location.lng(), objectType: lootType },
    ]);
  }, []);

  const addMarkers = useCallback((markers: MapMarker[]) => {
    setMarkerData((prevData) => [...prevData, ...markers]);
  }, []);

  const setMarkers = useCallback((markers: MapMarker[]) => {
    setMarkerData(markers);
    if (focusOnMarkers && markers.length > 0 && !hasAutoFittedRef.current && mapRef.current) {
      hasAutoFittedRef.current = true;
      fitMapToMarkers(markers);
    }
  }, [focusOnMarkers, fitMapToMarkers]);

  const removePinAt = useCallback((index: number) => {
    setMarkerData((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const deleteLastPin = useCallback(() => {
    setMarkerData((prevData) => (prevData.length > 0 ? prevData.slice(0, -1) : prevData));
  }, []);

  const clearAllPins = useCallback(() => {
    setMarkerData([]);
  }, []);

  const applyUserLocationToMap = useCallback(
    (pos: { lat: number; lng: number; accuracy?: number }) => {
      pendingUserCenterRef.current = pos;
      if (!mapRef.current || !window.google?.maps) return;

      // setCenter reliably jumps across arbitrary distances (e.g. default NYC -> user's state)
      mapRef.current.setCenter({ lat: pos.lat, lng: pos.lng });
      mapRef.current.setZoom(18);

      // Render/update a crisp "You Are Here" blue GPS dot + accuracy halo (clickable: false so pin drops still work right at your feet!)
      if (!userLocationMarkerRef.current) {
        userLocationMarkerRef.current = new window.google.maps.Marker({
          position: { lat: pos.lat, lng: pos.lng },
          map: mapRef.current,
          clickable: false,
          zIndex: 5,
          title: 'Your current GPS location',
          icon: {
            path: window.google.maps.SymbolPath.CIRCLE,
            fillColor: '#1F6FF2',
            fillOpacity: 1,
            strokeColor: '#FFFFFF',
            strokeWeight: 3,
            scale: 7.5,
          },
        });
      } else {
        userLocationMarkerRef.current.setMap(mapRef.current);
        userLocationMarkerRef.current.setPosition({ lat: pos.lat, lng: pos.lng });
      }

      if (typeof pos.accuracy === 'number' && Number.isFinite(pos.accuracy) && pos.accuracy > 0) {
        const radiusMeters = Math.max(6, Math.min(120, pos.accuracy));
        if (!userAccuracyCircleRef.current) {
          userAccuracyCircleRef.current = new window.google.maps.Circle({
            map: mapRef.current,
            center: { lat: pos.lat, lng: pos.lng },
            radius: radiusMeters,
            clickable: false,
            fillColor: '#1F6FF2',
            fillOpacity: 0.14,
            strokeColor: '#1F6FF2',
            strokeOpacity: 0.38,
            strokeWeight: 1.5,
            zIndex: 1,
          });
        } else {
          userAccuracyCircleRef.current.setMap(mapRef.current);
          userAccuracyCircleRef.current.setCenter({ lat: pos.lat, lng: pos.lng });
          userAccuracyCircleRef.current.setRadius(radiusMeters);
        }
      }
    },
    []
  );

  const recenterToUser = useCallback((): Promise<boolean> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onLocationError?.('Your browser does not support GPS geolocation.');
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finishSuccess = (position: GeolocationPosition) => {
        if (settled) return;
        settled = true;
        applyUserLocationToMap({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
        resolve(true);
      };

      const finishError = (err: GeolocationPositionError) => {
        if (settled) return;
        settled = true;
        if (err.code === 1) {
          onLocationError?.(
            'Location access is blocked. Allow Location for this site in your browser settings, then tap My GPS again.'
          );
        } else {
          onLocationError?.(
            'Could not lock onto your current GPS signal. Try stepping near a window and tapping My GPS again.'
          );
        }
        resolve(false);
      };

      // 1. Request a fresh high-accuracy GPS fix (maximumAge: 0 bypasses stale cached coordinates!)
      navigator.geolocation.getCurrentPosition(
        finishSuccess,
        (highAccErr) => {
          // If user explicitly denied permission, report immediately
          if (highAccErr.code === 1) {
            finishError(highAccErr);
            return;
          }
          // 2. Indoor fallback: if high-accuracy satellite lock timed out / unavailable, try Wi-Fi / cellular location
          navigator.geolocation.getCurrentPosition(
            finishSuccess,
            finishError,
            {
              enableHighAccuracy: false,
              maximumAge: 0,
              timeout: 6000,
            }
          );
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 8000,
        }
      );
    });
  }, [applyUserLocationToMap, onLocationError]);

  const fitAllPins = useCallback(() => {
    if (markerData.length > 0) {
      fitMapToMarkers(markerData);
    }
  }, [markerData, fitMapToMarkers]);

  const initializeMap = useCallback(() => {
    if (!mapDivRef.current || !window.google || !window.google.maps) {
      return;
    }

    if (mapRef.current) return;
    mapDivRef.current.innerHTML = '';

    const defaultCenter = pendingUserCenterRef.current
      ? { lat: pendingUserCenterRef.current.lat, lng: pendingUserCenterRef.current.lng }
      : { lat: 40.7128, lng: -74.006 };

    try {
      const initialIsSat = mapViewRef.current === 'satellite';
      mapRef.current = new window.google.maps.Map(mapDivRef.current, {
        zoom: 18,
        center: defaultCenter,
        mapTypeId: initialIsSat
          ? window.google.maps.MapTypeId.HYBRID
          : window.google.maps.MapTypeId.ROADMAP,
        tilt: 0,
        disableDefaultUI: false,
        zoomControl: true,
        streetViewControl: false,
        mapTypeControl: false,
        fullscreenControl: false,
        clickableIcons: false,
        backgroundColor: getTheme() === 'dark' ? DARK_MAP.ground : LIGHT_MAP.ground,
        styles: initialIsSat ? null : MAP_STYLES[getTheme()],
      });

      infoWindowRef.current = new window.google.maps.InfoWindow();
      setMapReady(true);
      window.google.maps.event.trigger(mapRef.current, 'resize');
      if (pendingUserCenterRef.current) {
        applyUserLocationToMap(pendingUserCenterRef.current);
      }
    } catch (error) {
      console.error('Error initializing map:', error);
      return;
    }

    if (initialMarkers.length > 0) {
      hasAutoFittedRef.current = true;
      setTimeout(() => fitMapToMarkers(initialMarkers), 100);
    } else if (!focusOnMarkers && navigator.geolocation && !pendingUserCenterRef.current) {
      // Only auto-center silently on mount if geolocation permission is ALREADY granted,
      // so mobile Safari/Chrome never silently burns or denies location before the user taps "My GPS".
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        void navigator.permissions
          .query({ name: 'geolocation' })
          .then((status) => {
            if (status.state === 'granted') {
              navigator.geolocation.getCurrentPosition(
                (position) => {
                  applyUserLocationToMap({
                    lat: position.coords.latitude,
                    lng: position.coords.longitude,
                    accuracy: position.coords.accuracy,
                  });
                },
                () => {},
                { enableHighAccuracy: true, maximumAge: 15000, timeout: 6000 }
              );
            }
          })
          .catch(() => {});
      }
    }

    if (!focusOnMarkers) {
      mapRef.current?.addListener('click', (event: google.maps.MapMouseEvent) => {
        if (event.latLng) {
          addMarker(event.latLng);
        }
      });
    }
  }, [addMarker, applyUserLocationToMap, focusOnMarkers, initialMarkers, fitMapToMarkers]);

  // Resize observer so Google Maps always paints cleanly on layout transitions
  useEffect(() => {
    if (typeof window === 'undefined' || !mapDivRef.current || !('ResizeObserver' in window)) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || entry.contentRect.width <= 0 || entry.contentRect.height <= 0) return;

      if (containerResizeTimeout.current) {
        clearTimeout(containerResizeTimeout.current);
      }

      containerResizeTimeout.current = setTimeout(() => {
        if (mapRef.current && window.google?.maps) {
          window.google.maps.event.trigger(mapRef.current, 'resize');
        } else if (window.google?.maps) {
          initializeMap();
        }
      }, 100);
    });

    observer.observe(mapDivRef.current);

    return () => {
      if (containerResizeTimeout.current) {
        clearTimeout(containerResizeTimeout.current);
        containerResizeTimeout.current = null;
      }
      observer.disconnect();
    };
  }, [initializeMap]);

  const showInfoWindow = useCallback((pinId: string, title: string, description: string) => {
    const marker = markerPinMap.current.get(pinId);
    if (marker && infoWindowRef.current) {
      const data = marker.get('markerData') as MapMarker;
      const isCollected = Boolean(data?.isCollected);
      const isGift = data?.objectType === 'giftCard';

      const pillBg = isCollected ? 'var(--meadow-soft)' : isGift ? 'var(--epic-soft)' : 'var(--gold-soft)';
      const pillInk = isCollected ? 'var(--meadow-dark)' : isGift ? 'var(--epic-dark)' : 'var(--gold-text)';
      const pillBorder = isCollected ? 'var(--meadow)' : isGift ? 'var(--epic)' : 'var(--gold-dark)';

      const content = `
        <div style="
          padding: 12px 2px 4px;
          font-family: var(--font-ui, system-ui, sans-serif);
          min-width: 230px;
          color: var(--ink);
        ">
          <div style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 8px;
          ">
            <h3 style="
              margin: 0;
              color: var(--ink);
              font-family: var(--font-display, system-ui, sans-serif);
              font-size: 15px;
              font-weight: 800;
            ">${title}</h3>
            <span style="
              color: ${pillInk};
              border: 1.5px solid ${pillBorder};
              background: ${pillBg};
              padding: 2px 8px;
              border-radius: 999px;
              font-size: 10px;
              font-weight: 800;
              text-transform: uppercase;
              letter-spacing: 0.06em;
              white-space: nowrap;
            ">${isCollected ? 'Claimed' : isGift ? 'Gift Card' : 'Gold Coin'}</span>
          </div>

          <div style="
            color: var(--ink-2);
            font-family: var(--font-data, monospace);
            font-size: 11.5px;
            font-weight: 600;
            line-height: 1.55;
            padding: 8px 10px;
            border-radius: 8px;
            background: var(--surface-alt);
            border: 1.5px solid var(--line);
          ">
            ${description}
          </div>
        </div>
      `;

      infoWindowRef.current.setContent(content);
      infoWindowRef.current.open(mapRef.current, marker);
    }
  }, []);

  const highlightPin = useCallback((pinId: string) => {
    const nextHighlighted = highlightedPinId === pinId ? null : pinId;
    setHighlightedPinId(nextHighlighted);
    onPinSelect?.(nextHighlighted);

    const marker = markerPinMap.current.get(pinId);
    if (marker) {
      const data = marker.get('markerData') as MapMarker;
      if (nextHighlighted) {
        mapRef.current?.panTo(marker.getPosition()!);
        const currentZoom = mapRef.current?.getZoom() || 17;
        if (currentZoom < 17) mapRef.current?.setZoom(17);

        if (data.title && data.description) {
          showInfoWindow(pinId, data.title, data.description);
        }
      } else {
        infoWindowRef.current?.close();
      }
    }
  }, [highlightedPinId, onPinSelect, showInfoWindow]);

  // Sync pins after the async map load, including drafts restored on mode changes.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !window.google) return;

    currentGoogleMarkers.current.forEach((marker) => marker.setMap(null));
    currentGoogleMarkers.current = [];
    markerPinMap.current.clear();

    markerData.forEach((data, idx) => {
      const isHighlighted = Boolean(data.id && highlightedPinId === data.id);
      const marker = new window.google.maps.Marker({
        position: { lat: data.lat, lng: data.lng },
        map: mapRef.current,
        draggable: !focusOnMarkers,
        title: data.title || `Loot #${idx + 1}`,
        icon: createPinIcon(Boolean(data.isCollected), isHighlighted, data.objectType),
        zIndex: isHighlighted ? 999 : idx + 1,
      });

      marker.set('markerData', data);

      if (data.id) {
        markerPinMap.current.set(data.id, marker);
      }

      if (!focusOnMarkers) {
        marker.addListener('dragend', () => {
          const newPosition = marker.getPosition();
          if (newPosition) {
            setMarkerData((prevData) =>
              prevData.map((m, i) =>
                i === idx
                  ? { ...m, lat: newPosition.lat(), lng: newPosition.lng() }
                  : m
              )
            );
          }
        });
      } else if (data.id) {
        marker.addListener('click', () => {
          highlightPin(data.id!);
        });
      }

      currentGoogleMarkers.current.push(marker);
    });

    onMarkersChange?.(markerData);
  }, [mapReady, markerData, onMarkersChange, highlightedPinId, createPinIcon, focusOnMarkers, highlightPin]);

  useImperativeHandle(ref, () => ({
    getMarkers: () => markerData,
    addMarkers,
    setMarkers,
    removePinAt,
    deleteLastPin,
    clearAllPins,
    highlightPin,
    showInfoWindow,
    recenterToUser,
    fitAllPins,
  }));

  useEffect(() => {
    const timer = setTimeout(() => {
      if (window.google && mapDivRef.current && !mapRef.current) {
        initializeMap();
      } else if (mapRef.current && window.google) {
        window.google.maps.event.trigger(mapRef.current, 'resize');
      }
    }, 80);

    return () => clearTimeout(timer);
  }, [initializeMap]);

  useEffect(() => {
    return () => {
      if (mapRef.current) {
        currentGoogleMarkers.current.forEach((marker) => marker.setMap(null));
        currentGoogleMarkers.current = [];
        userLocationMarkerRef.current?.setMap(null);
        userLocationMarkerRef.current = null;
        userAccuracyCircleRef.current?.setMap(null);
        userAccuracyCircleRef.current = null;
        mapRef.current = null;
      }
    };
  }, []);

  return (
    <>
      <div
        id="map"
        ref={mapDivRef}
        style={{
          width: '100%',
          height: '100%',
          backgroundColor: 'var(--surface-alt)',
        }}
      >
        <div
          style={{
            height: '100%',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--ink-3)',
            fontWeight: 700,
            fontSize: '0.88rem',
          }}
        >
          Loading field map…
        </div>
      </div>
      <Script
        src={`https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_API_KEY}&libraries=geometry`}
        strategy="afterInteractive"
        onLoad={() => {
          if (window.google && mapDivRef.current) {
            initializeMap();
          } else {
            setTimeout(() => {
              if (window.google && mapDivRef.current) {
                initializeMap();
              }
            }, 600);
          }
        }}
        onError={(e) => {
          console.error('Failed to load Google Maps script:', e);
        }}
      />
    </>
  );
});

MapComponent.displayName = 'MapComponent';

export default MapComponent;
