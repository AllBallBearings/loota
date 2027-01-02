'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { LootaLogoMark } from './LootaLogo';
import { ThemeToggle } from './ThemeToggle';
import { isOwnerDevice } from '@/lib/hostIdentity';

const NAV = [{ href: '/', label: 'Host a Hunt' }];
const SUPPORT = { href: '/support', label: 'Support' };
/** Shown once the owner has unlocked the dashboard on this device. */
const OWNER_NAV = [
  { href: '/admin', label: 'Admin' },
  { href: '/ar-lab', label: 'AR Lab' },
  { href: '/swagger', label: 'API' },
];

interface TopBarProps {
  /** Show the animated word reel next to the brand mark. */
  reel?: boolean;
  /** Slot rendered in the middle or right of the bar. */
  centerSlot?: React.ReactNode;
  /** Slot rendered at the far right of the bar, after the nav. */
  actions?: React.ReactNode;
  current?: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  reel = false,
  centerSlot,
  actions,
  current,
}) => {
  const [owner, setOwner] = useState(false);
  useEffect(() => setOwner(isOwnerDevice()), []);
  // The owner's links take Support's place, so the bar still fits a phone.
  const showOwnerNav = owner || OWNER_NAV.some((item) => item.href === current);

  return (
  <header className="topbar">
    <Link href="/" className="brand" aria-label="Loota home">
      <LootaLogoMark size={34} />
      <span className="brand__stack">
        <span className="brand__row">
          <span className="brand__word">Loota</span>
          {reel && (
            <span className="brand__reel" aria-hidden="true">
              <span className="brand__reel-track">
                <span>coin drop</span>
                <span>park quest</span>
                <span>gift stash</span>
                <span>crew hunt</span>
                <span>coin drop</span>
              </span>
            </span>
          )}
        </span>
      </span>
    </Link>

    {centerSlot && <div className="topbar__center">{centerSlot}</div>}

    <ThemeToggle iconOnly className="btn btn--subtle btn--icon topbar__theme" />

    <nav className="topnav" aria-label="Primary">
      {[...NAV, ...(showOwnerNav ? OWNER_NAV : [SUPPORT])].map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={current === item.href ? 'page' : undefined}
        >
          {item.label}
        </Link>
      ))}
      {actions && (
        <>
          <span className="topbar__divider" aria-hidden="true" />
          <div className="topbar__actions">{actions}</div>
        </>
      )}
    </nav>
  </header>
  );
};

export const Footer: React.FC = () => (
  <footer className="footer">
    <div className="footer__inner">
      <span className="footer__copy">
        <LootaLogoMark size={20} />
        © {new Date().getFullYear()} Loota · Real-World AR Hunts
      </span>
      <nav className="footer__links">
        <Link href="/support">Support</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/swagger">API Docs</Link>
      </nav>
    </div>
  </footer>
);
