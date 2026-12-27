'use client';

import React, { useEffect } from 'react';
import { Icons } from './Icons';
import { LootToken3D } from './LootToken3D';
import type { HuntData } from '@/types/hunt';

export function HostNote({ hunt }: { hunt: HuntData }) {
  if (!hunt.hostNote) return null;
  return (
    <div className="host-note" data-testid="host-note">
      <span className="host-note__from">A note from {hunt.creator?.name || 'your host'}</span>
      <p className="host-note__text">{hunt.hostNote}</p>
    </div>
  );
}

function Item({ icon, tone, title, children }: { icon: React.ReactNode; tone: string; title: string; children: React.ReactNode }) {
  return (
    <li className="welcome__item">
      <span className={`welcome__icon welcome__icon--${tone}`} aria-hidden="true">{icon}</span>
      <span>
        <strong>{title}</strong>
        {children}
      </span>
    </li>
  );
}

function PrizeList({ hunt }: { hunt: HuntData }) {
  // Pins stay hidden until the hunt starts, so assume coins until we know otherwise.
  const scoring = hunt.pins.length && !hunt.pins.some((p) => (p.objectType ?? 'coin') === 'coin') ? 'loot' : 'coins';
  const prizes = hunt.prizes ?? [];

  if (!prizes.length) {
    return (
      <ul className="welcome__list">
        <Item icon={<Icons.Trophy size={18} weight="fill" />} tone="gold" title="Bragging rights">
          Collect the most {scoring} to win. If your host promised a prize, they will contact the winner.
        </Item>
      </ul>
    );
  }

  return (
    <>
      <ul className="welcome__list">
        {prizes.map((prize, i) => {
          const count = prize.totalCount > 1 ? ` × ${prize.totalCount}` : '';
          const claimed = prize.totalCount - prize.availableCount;
          return (
            <Item
              key={i}
              icon={prize.pinId ? <Icons.Gift size={18} weight="fill" /> : <Icons.Trophy size={18} weight="fill" />}
              tone={prize.pinId ? 'epic' : 'gold'}
              title={`${prize.title}${count}`}
            >
              {prize.pinId ? 'Find this gift card in the hunt to win it.' : `Grand prize for whoever collects the most ${scoring}.`}
              {claimed > 0 && ` ${prize.availableCount} of ${prize.totalCount} left.`}
            </Item>
          );
        })}
      </ul>
      <p className="welcome__hint">Win one and its code unlocks on this phone when the hunt ends.</p>
    </>
  );
}

/** First thing a player sees: the host's note, what they can win, how to play, and which pop-ups to allow. */
export function HuntWelcomeModal({ hunt, onClose, action }: { hunt: HuntData; onClose: () => void; action: React.ReactNode }) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const giftLimit = hunt.collectionLimits?.find((l) => l.objectType === 'giftCard')?.maxPerPlayer;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="How this hunt works" data-testid="hunt-welcome">
      <div className="modal-card welcome">
        <div className="welcome__scroll">
          <div className="launch__hero">
            <LootToken3D type="coin" size="lg" />
            <h2 className="launch__title">{hunt.name || 'Loota Treasure Hunt'}</h2>
            <p className="launch__sub">
              {hunt.creator?.name ? `${hunt.creator.name} hid real-world loot for you to find.` : 'There is real-world loot for you to find.'}
            </p>
          </div>

          <div className="welcome__body">
            <HostNote hunt={hunt} />

            <section>
              <h3 className="welcome__heading">What you can win</h3>
              <PrizeList hunt={hunt} />
            </section>

            <section>
              <h3 className="welcome__heading">How to play</h3>
              <ol className="welcome__list">
                <Item icon="1" tone="blaze" title="Follow the arrow">It points to the nearest loot. Walk that way.</Item>
                <Item icon="2" tone="blaze" title="Look through your camera">Coins and gift cards float in the world around you.</Item>
                <Item icon="3" tone="blaze" title="Grab it first">
                  Aim at the loot and press Hold to Summon until it reaches you.
                  {giftLimit ? ` You can take up to ${giftLimit} gift ${giftLimit === 1 ? 'card' : 'cards'}.` : ''}
                </Item>
              </ol>
            </section>

            <section>
              <h3 className="welcome__heading">Tap Allow on every pop-up</h3>
              <p style={{ margin: '0 0 0.7rem', fontSize: '0.9rem' }}>
                Your phone will ask for these when you start. You need all three to play.
              </p>
              <ul className="welcome__list">
                <Item icon={<Icons.Locate size={18} weight="fill" />} tone="sky" title="Location">
                  Guides you to the loot. Keep Precise Location on.
                </Item>
                <Item icon={<Icons.Camera size={18} weight="fill" />} tone="sky" title="Camera">
                  Shows the loot in front of you.
                </Item>
                <Item icon={<Icons.Motion size={18} weight="fill" />} tone="sky" title="Motion and direction">
                  Keeps the arrow and loot lined up as you move.
                </Item>
              </ul>
              <p className="welcome__hint">
                Tapped Don&apos;t Allow by mistake? Turn it back on for your browser in your phone&apos;s settings, then reload this page.
              </p>
            </section>
          </div>
        </div>

        <div className="welcome__foot">{action}</div>
      </div>
    </div>
  );
}
