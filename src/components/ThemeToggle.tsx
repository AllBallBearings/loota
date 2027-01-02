'use client';

import React, { useEffect, useState } from 'react';
import { Icons } from './Icons';

export function ThemeToggle({ className = 'btn btn--subtle btn--xs', iconOnly = false }: { className?: string; iconOnly?: boolean }) {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.dataset.theme === 'dark');
  }, []);

  const toggle = () => {
    const theme = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('loota_theme', theme);
    } catch {
      // Private browsing: the choice just lasts for this page.
    }
    setDark(!dark);
  };

  const label = dark ? 'Light mode' : 'Dark mode';
  return (
    <button type="button" className={className} onClick={toggle} aria-label={label} title={label}>
      {dark ? <Icons.Sun size={17} weight="fill" /> : <Icons.Moon size={17} weight="fill" />}
      {!iconOnly && label}
    </button>
  );
}
