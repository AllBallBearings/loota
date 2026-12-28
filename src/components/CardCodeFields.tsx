'use client';

import React from 'react';

/**
 * Code, PIN/CVV and expiry inputs, one row per gift card. The value is one card
 * per line in the cardPayload() format; a new row appears until `max` is reached.
 */
export function CardCodeFields({
  label,
  name,
  max,
  value,
  onChange,
}: {
  /** Accessible name of the first code input. */
  label: string;
  name: string;
  max: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const cards = value ? value.split('\n') : [];
  const rows = Math.max(1, cards.length, Math.min(max, cards.filter((card) => card.trim()).length + 1));

  const write = (next: string[]) => {
    while (next.length && !next[next.length - 1].trim()) next.pop();
    onChange(next.join('\n'));
  };

  const set = (row: number, part: number, text: string) => {
    const next = Array.from({ length: Math.max(rows, cards.length) }, (_, i) => cards[i] ?? '');
    const parts = next[row].split('\t');
    while (parts.length < 3) parts.push('');
    parts[part] = text;
    next[row] = parts.some(Boolean) ? parts.join('\t') : '';
    write(next);
  };

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {Array.from({ length: rows }, (_, row) => {
        const [code = '', pin = '', expiry = ''] = (cards[row] ?? '').split('\t');
        const suffix = row ? ` ${row + 1}` : '';
        return (
          <div key={row} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <input aria-label={`${label}${suffix}`} className="input" style={{ flex: '1 0 100%' }}
              placeholder="Redeem code, card number or https:// link" autoComplete="off" value={code}
              onChange={(e) => set(row, 0, e.target.value)}
              onPaste={(e) => {
                // Pasting a list of codes fills one row per line.
                const pasted = e.clipboardData.getData('text').split('\n').map((l) => l.trim()).filter(Boolean);
                if (pasted.length < 2) return;
                e.preventDefault();
                write([...cards.slice(0, row), ...pasted, ...cards.slice(row + 1)]);
              }} />
            <input aria-label={`${name} PIN or CVV${suffix}`} className="input" style={{ flex: 1, minWidth: 0 }}
              placeholder="PIN / CVV (optional)" autoComplete="off" maxLength={50} value={pin}
              onChange={(e) => set(row, 1, e.target.value)} />
            <input aria-label={`${name} expiry${suffix}`} className="input" style={{ flex: 1, minWidth: 0 }}
              placeholder="Expiry (optional)" autoComplete="off" maxLength={20} value={expiry}
              onChange={(e) => set(row, 2, e.target.value)} />
          </div>
        );
      })}
    </div>
  );
}
