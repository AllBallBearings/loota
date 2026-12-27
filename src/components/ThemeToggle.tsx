'use client';

import React, { useSyncExternalStore } from 'react';
import { Icons } from './Icons';
import { getTheme, setTheme, subscribeToTheme, type Theme } from '@/lib/theme';

export const useTheme = (): Theme => useSyncExternalStore(subscribeToTheme, getTheme, () => 'light');

export function ThemeToggle({ className = 'theme-toggle', showLabel = false }: { className?: string; showLabel?: boolean }) {
  const isDark = useTheme() === 'dark';
  const label = isDark ? 'Switch to light mode' : 'Switch to dark mode';
  const Icon = isDark ? Icons.Sun : Icons.Moon;
  return (
    <button
      type="button"
      className={className}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label={label}
      title={label}
      data-testid="theme-toggle"
    >
      <Icon size={18} weight="fill" />
      {showLabel && <span>{label}</span>}
    </button>
  );
}
