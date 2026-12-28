'use client';

import React, { useEffect, useState } from 'react';

export function ThemeToggle({ className = 'btn btn--subtle btn--xs' }: { className?: string }) {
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

  return (
    <button type="button" className={className} onClick={toggle} aria-pressed={dark}>
      {dark ? '\u2600\uFE0F Light mode' : '\uD83C\uDF19 Dark mode'}
    </button>
  );
}
