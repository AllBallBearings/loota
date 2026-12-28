'use client';

import React, { useId, useState } from 'react';
import { CARD_BRANDS, findCardBrand } from '@/lib/cardBrands';
import { CARD_LOGOS } from '@/lib/cardLogos';

const ANY = { id: '', name: 'Any gift card', from: '#8B5CF6', to: '#EC4899' };

/** Searchable dropdown of gift card brands. An empty value means a generic card. */
export function CardBrandSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (brandId: string) => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = query !== null;
  const selected = findCardBrand(value) ?? ANY;
  const needle = (query ?? '').trim().toLowerCase();
  const options = [ANY, ...CARD_BRANDS].filter((o) => o.name.toLowerCase().includes(needle));

  const pick = (id: string) => {
    onChange(id);
    setQuery(null);
  };

  return (
    <div style={{ position: 'relative' }}>
      <span
        aria-hidden="true"
        style={{
          position: 'absolute', left: 10, top: 13, width: 24, height: 16, borderRadius: 3,
          background: `linear-gradient(135deg, ${selected.from}, ${selected.to})`,
          display: 'grid', placeItems: 'center',
        }}
      >
        {CARD_LOGOS[selected.id] && (
          <svg viewBox="0 0 24 24" width="14" height="14" fill="#fff">
            <path d={CARD_LOGOS[selected.id]} />
          </svg>
        )}
      </span>
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        className="input"
        style={{ paddingLeft: 42, width: '100%' }}
        autoComplete="off"
        placeholder="Search brands…"
        value={query ?? selected.name}
        onFocus={() => {
          setQuery('');
          setActive(0);
        }}
        onClick={() => setQuery((q) => q ?? '')}
        onBlur={() => setQuery(null)}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) return setQuery('');
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => (i + step + options.length) % Math.max(1, options.length));
          } else if (e.key === 'Enter' && open) {
            e.preventDefault();
            if (options[active]) pick(options[active].id);
          } else if (e.key === 'Escape') {
            setQuery(null);
          }
        }}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          style={{
            position: 'absolute', zIndex: 20, left: 0, right: 0, margin: '2px 0 0', padding: 4,
            listStyle: 'none', maxHeight: 220, overflowY: 'auto', borderRadius: 10,
            background: 'var(--surface, #fff)', border: '2px solid var(--ink, #111)',
          }}
        >
          {options.map((option, i) => (
            <li
              key={option.id}
              role="option"
              aria-selected={option.id === value}
              // Keeps focus on the input so blur does not close the list first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(option.id)}
              style={{
                padding: '9px 10px', borderRadius: 6, cursor: 'pointer',
                fontWeight: option.id === value ? 800 : 500,
                background: i === active ? 'rgba(127,127,127,0.2)' : 'transparent',
              }}
            >
              {option.name}
            </li>
          ))}
          {!options.length && <li style={{ padding: '9px 10px' }}>No match</li>}
        </ul>
      )}
    </div>
  );
}
