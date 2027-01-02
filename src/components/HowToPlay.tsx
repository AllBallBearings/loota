'use client';

import React from 'react';
import type { HuntData } from '@/types/hunt';

function prizeLines(hunt: HuntData): string[] {
  const drops = hunt.pinCount ?? hunt.pins.length;
  const prizes = hunt.prizes ?? [];
  const hidden = prizes.filter((p) => p.pinId !== null);
  const cards = hidden.reduce((sum, p) => sum + p.totalCount, 0);
  const lines = [`${drops} loot ${drops === 1 ? 'drop is' : 'drops are'} hidden. Collect as many coins as you can.`];
  if (cards) lines.push(`${cards} gift card ${cards === 1 ? 'prize' : 'prizes'} hidden in the hunt.`);
  for (const prize of prizes.filter((p) => p.pinId === null)) {
    lines.push(`Grand prize for the most coins: ${prize.title}.`);
  }
  const limit = hunt.collectionLimits?.find((l) => l.objectType === 'giftCard')?.maxPerPlayer;
  if (cards && limit) lines.push(`Each player can win up to ${limit} gift ${limit === 1 ? 'card' : 'cards'}.`);
  if (!prizes.length) lines.push('This hunt is just for fun: bragging rights to whoever collects the most.');
  return lines;
}

/** Shown when a player first opens a hunt, and again from Options. */
export function HowToPlay({
  hunt,
  onClose,
  playing = false,
}: {
  hunt: HuntData;
  onClose: () => void;
  /** Opened mid-hunt, when joining and permissions are already done. */
  playing?: boolean;
}) {
  return (
    <div className="howto" role="dialog" aria-modal="true" aria-labelledby="howto-title" data-testid="how-to-play">
      <div className="howto__card">
        <h2 id="howto-title">How to play</h2>

        {hunt.hostNote && (
          <section className="howto__note">
            <h3>A note from {hunt.creator?.name || 'your host'}</h3>
            <p style={{ whiteSpace: 'pre-wrap' }}>{hunt.hostNote}</p>
          </section>
        )}

        <ol>
          {!playing && <li>Enter your name and phone number, then join.</li>}
          <li>Follow the arrow to the nearest loot.</li>
          <li>Get close, aim at it and hold the red button to pull it in. First come, first served.</li>
          <li>The hunt ends when all loot is found or your host ends it.</li>
        </ol>

        <h3>What you can win</h3>
        <ul>
          {prizeLines(hunt).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        {!playing && (
        <section className="howto__permissions">
          <h3>Tap Allow on everything</h3>
          <p>
            Your phone will ask to use your <strong>location</strong>, <strong>camera</strong>, and{' '}
            <strong>motion &amp; orientation</strong>. Allow all of them, or you can&apos;t take part.
          </p>
        </section>
        )}

        <button type="button" className="ar-cta ar-cta--blaze ar-cta--xl" onClick={onClose}>
          {playing ? 'Back to the hunt' : 'Got it, let’s play'}
        </button>
      </div>
    </div>
  );
}
