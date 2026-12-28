'use client';

import React from 'react';
import { CardBrandSelect } from './CardBrandSelect';
import { CardCodeFields } from './CardCodeFields';
import { cardPayload, findCardBrand } from '@/lib/cardBrands';
import { AFFILIATE_PARTNERS } from '@/lib/affiliate-partners';
import type { PrizeTier } from '@/types/hunt';

export interface PinPrizeDraft {
  max: number;
  title: string;
  /** One card per line, in the cardPayload() format. */
  codes: string;
  brand?: string;
}

export interface PrizeDraft {
  tier: PrizeTier;
  adminKey: string;
  maxGiftCards: string;
  maxCoins: string;
  grandTitle: string;
  grandCode: string;
  grandBrand?: string;
  hideBrands?: boolean;
}

export const EMPTY_PIN_DRAFT: PinPrizeDraft = { max: 1, title: '', codes: '' };
export const EMPTY_PRIZE_DRAFT: PrizeDraft = {
  tier: 'FOR_FUN',
  adminKey: '',
  maxGiftCards: '',
  maxCoins: '',
  grandTitle: '',
  grandCode: '',
};

const lines = (value: string) => value.split('\n').filter((line) => line.trim());

/** Turns the drafts into the prize fields of POST /api/hunts. Throws a user-facing message. */
export function buildPrizeRequest(
  draft: PrizeDraft,
  pins: { objectType?: string }[],
  pinDrafts: PinPrizeDraft[]
) {
  const prizes: Record<string, unknown>[] = [];
  if (draft.tier !== 'FOR_FUN') {
    pins.forEach((pin, pinIndex) => {
      if (pin.objectType !== 'giftCard') return;
      const entry = pinDrafts[pinIndex] ?? EMPTY_PIN_DRAFT;
      const codes = lines(entry.codes);
      if (codes.length > entry.max) throw new Error(`Pin ${pinIndex + 1} has more codes than collectors.`);
      const brand = findCardBrand(entry.brand)?.name;
      for (const code of codes) {
        prizes.push({ pinIndex, brand, title: entry.title.trim() || `${brand ? `${brand} ` : ''}Gift Card`, payload: cardPayload(code) });
      }
    });
    if (draft.grandCode.trim()) {
      prizes.push({
        brand: findCardBrand(draft.grandBrand)?.name,
        title: draft.grandTitle.trim() || 'Grand Prize Gift Card',
        payload: cardPayload(draft.grandCode),
      });
    }
    if (!prizes.length) throw new Error('Paste at least one gift card code or claim link.');
  }

  const limit = (objectType: string, value: string) =>
    value ? [{ objectType, maxPerPlayer: Number(value) }] : [];

  return {
    prizeTier: draft.tier,
    hideCardBrands: draft.hideBrands === true,
    prizes,
    collectionLimits: [...limit('giftCard', draft.maxGiftCards), ...limit('coin', draft.maxCoins)],
    pinMax: pins.map((_, i) => pinDrafts[i]?.max ?? 1),
    cardBrands: pins.map((pin, i) => (pin.objectType === 'giftCard' ? pinDrafts[i]?.brand : undefined)),
  };
}

export function PrizeSetup({
  draft,
  onChange,
  pins,
  pinDrafts,
  onPinChange,
}: {
  draft: PrizeDraft;
  onChange: (patch: Partial<PrizeDraft>) => void;
  pins: { objectType?: string }[];
  pinDrafts: PinPrizeDraft[];
  onPinChange: (index: number, patch: Partial<PinPrizeDraft>) => void;
}) {
  const limitSelect = (label: string, id: string, value: string, key: 'maxGiftCards' | 'maxCoins') => (
    <div className="field">
      <label className="field__label" htmlFor={id}>{label}</label>
      <select id={id} className="input" value={value} onChange={(e) => onChange({ [key]: e.target.value })}>
        <option value="">Unlimited</option>
        {[1, 2, 3, 5, 10].map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>
    </div>
  );

  // Typing a card into a "For Fun" hunt makes it a gift card hunt.
  const prizeSwitch: Partial<PrizeDraft> =
    draft.tier === 'FOR_FUN' ? { tier: 'HOST_SUPPLIED', maxGiftCards: draft.maxGiftCards || '1' } : {};

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="prize-tier">Prize type</label>
        <select
          id="prize-tier"
          className="input"
          value={draft.tier}
          onChange={(e) => {
            const tier = e.target.value as PrizeTier;
            onChange({ tier, ...(tier !== 'FOR_FUN' && !draft.maxGiftCards ? { maxGiftCards: '1' } : {}) });
          }}
        >
          <option value="FOR_FUN">For Fun (unlimited players)</option>
          <option value="HOST_SUPPLIED">Add a Gift Card Prize (up to 50 players)</option>
          <option value="VERIFIED">Verified prize (admin only)</option>
        </select>
      </div>

      {draft.tier === 'VERIFIED' && (
        <div className="field">
          <label className="field__label" htmlFor="admin-key">Admin key</label>
          <input id="admin-key" type="password" className="input" value={draft.adminKey}
            onChange={(e) => onChange({ adminKey: e.target.value })} />
        </div>
      )}

      {draft.tier !== 'FOR_FUN' && (
        <>
          <p style={{ fontSize: '0.78rem', margin: '0.5rem 0' }}>
            Need a gift card? Buy one here →{' '}
            {AFFILIATE_PARTNERS.map((partner) => (
              <a key={partner.id} href={partner.url} target="_blank" rel="noopener noreferrer sponsored"
                style={{ marginRight: 8, textDecoration: 'underline' }}>
                {partner.name}
              </a>
            ))}
            <br />
            Then paste the e-gift code or claim link back here.
          </p>
          <div className="field">
            <label className="field__label" htmlFor="grand-title">Grand prize for the most coins (optional)</label>
            <CardBrandSelect label="Grand prize card brand" value={draft.grandBrand ?? ''}
              onChange={(grandBrand) => onChange({ grandBrand })} />
            <input id="grand-title" className="input" placeholder="$25 Starbucks Gift Card" value={draft.grandTitle}
              onChange={(e) => onChange({ grandTitle: e.target.value })} />
            <CardCodeFields label="Grand prize code or claim link" name="Grand prize" max={1}
              value={draft.grandCode} onChange={(grandCode) => onChange({ grandCode })} />
          </div>
        </>
      )}

      {(draft.tier !== 'FOR_FUN' || pins.some((pin) => pin.objectType === 'giftCard')) && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: '0.85rem' }}>
          <input type="checkbox" checked={draft.hideBrands ?? false}
            onChange={(e) => onChange({ hideBrands: e.target.checked })} />
          Keep card types a surprise (players just see &ldquo;Gift Card&rdquo;)
        </label>
      )}

      {limitSelect('Max gift cards per player', 'max-gift', draft.maxGiftCards, 'maxGiftCards')}
      {limitSelect('Max coins per player', 'max-coin', draft.maxCoins, 'maxCoins')}

      {pins.map((pin, index) => {
        const entry = pinDrafts[index] ?? EMPTY_PIN_DRAFT;
        const isGift = pin.objectType === 'giftCard';
        return (
          <div key={index} className="field">
            <label className="field__label" htmlFor={`pin-max-${index}`}>
              Pin {index + 1} ({isGift ? 'Gift Card' : 'Coin'}): how many players can collect it?
            </label>
            <input id={`pin-max-${index}`} type="number" min={1} max={1000} className="input" value={entry.max}
              onChange={(e) =>
                onPinChange(index, { max: Math.min(1000, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })
              } />
            {isGift && (
              <CardBrandSelect label={`Pin ${index + 1} card brand`} value={entry.brand ?? ''}
                onChange={(brand) => onPinChange(index, { brand })} />
            )}
            {isGift && (
              <>
                <input aria-label={`Pin ${index + 1} prize title`} className="input" placeholder="$10 Coffee Card"
                  value={entry.title} onChange={(e) => onPinChange(index, { title: e.target.value })} />
                <CardCodeFields label={`Pin ${index + 1} codes`} name={`Pin ${index + 1}`} max={entry.max}
                  value={entry.codes}
                  onChange={(codes) => {
                    onPinChange(index, { codes });
                    if (prizeSwitch.tier && codes.trim()) onChange(prizeSwitch);
                  }} />
              </>
            )}
          </div>
        );
      })}
    </>
  );
}
