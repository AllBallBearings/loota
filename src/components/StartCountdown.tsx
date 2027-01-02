'use client';

import React, { useEffect, useState } from 'react';

const pad = (n: number) => String(n).padStart(2, '0');

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h ${Math.floor((total % 3600) / 60)}m`;
  const rest = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

/** `startsInMs` comes from the server; the clock time shows in the viewer's time zone. */
export function StartCountdown({ startsAt, startsInMs }: { startsAt?: string | null; startsInMs?: number | null }) {
  const [remaining, setRemaining] = useState(startsInMs ?? 0);

  useEffect(() => {
    const target = Date.now() + (startsInMs ?? 0);
    setRemaining(startsInMs ?? 0);
    const timer = window.setInterval(() => setRemaining(target - Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [startsInMs]);

  if (!startsAt) {
    return <strong data-testid="start-countdown">Waiting for the host to start the hunt.</strong>;
  }
  return (
    <strong data-testid="start-countdown">
      Starts in {formatRemaining(remaining)}, on{' '}
      {new Date(startsAt).toLocaleString([], {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })}
      .
    </strong>
  );
}
