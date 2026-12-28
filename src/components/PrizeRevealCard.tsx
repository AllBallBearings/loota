'use client';

import React, { useState } from 'react';
import { Icons } from '@/components/Icons';
import type { ClaimedPrize } from '@/types/hunt';

export function PrizeRevealCard({ prize }: { prize: ClaimedPrize }) {
  const [copied, setCopied] = useState(false);
  const secret = prize.revealPayload;

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      data-testid="prize-reveal-card"
      style={{
        background: 'var(--surface, #fffdf8)',
        color: 'var(--ink, #1c1a17)',
        border: '2px solid currentColor',
        borderRadius: 16,
        padding: 14,
        textAlign: 'left',
        display: 'grid',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800 }}>
        <Icons.Gift size={18} weight="fill" />
        <span>{prize.title}</span>
      </div>
      <span className={`badge ${prize.verificationLevel === 'UNVERIFIED' ? 'badge--gold' : 'badge--meadow'}`} style={{ justifySelf: 'start' }}>
        {prize.verificationLevel === 'UNVERIFIED' ? 'Host-Supplied (Unverified)' : 'Verified Prize'}
      </span>
      {prize.status === 'PENDING_REVIEW' && (
        <p style={{ margin: 0, fontSize: 13 }}>Your claim is being reviewed. Check back soon.</p>
      )}
      {prize.locked && prize.status !== 'PENDING_REVIEW' && (
        <p style={{ margin: 0, fontSize: 13 }}>You won this! The code unlocks here when the hunt ends.</p>
      )}
      {prize.errorMessage && <p style={{ margin: 0, fontSize: 13 }}>{prize.errorMessage}</p>}
      {secret?.code && (
        <button type="button" className="btn btn--subtle" onClick={() => copy(secret.code!)}>
          <Icons.Copy size={14} />
          <code data-testid="prize-code">{secret.code}</code>
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      )}
      {secret?.pin && <p style={{ margin: 0, fontSize: 13 }}>PIN / CVV: <code>{secret.pin}</code></p>}
      {secret?.claimUrl?.startsWith('https://') && (
        <a className="btn btn--gold" href={secret.claimUrl} target="_blank" rel="noopener noreferrer">
          <Icons.External size={14} />
          Claim gift card
        </a>
      )}
      {secret?.notes && <p style={{ margin: 0, fontSize: 13 }}>{secret.notes}</p>}
    </div>
  );
}
