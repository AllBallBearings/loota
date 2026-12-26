'use client';

import React from 'react';

export interface StartDraft {
  mode: 'now' | 'countdown' | 'scheduled' | 'manual';
  minutes: string;
  at: string;
}

export const EMPTY_START_DRAFT: StartDraft = { mode: 'now', minutes: '15', at: '' };

export function buildStartRequest(draft: StartDraft) {
  if (draft.mode === 'manual') return { manualStart: true };
  if (draft.mode === 'countdown') {
    const minutes = Number(draft.minutes);
    if (!(minutes > 0)) throw new Error('Enter how many minutes until the hunt starts.');
    return { startInMinutes: minutes };
  }
  if (draft.mode === 'scheduled') {
    const at = new Date(draft.at);
    if (!(at.getTime() > Date.now())) throw new Error('Pick a start time in the future.');
    return { startsAt: at.toISOString() };
  }
  return {};
}

export function StartSetup({ draft, onChange }: { draft: StartDraft; onChange: (draft: StartDraft) => void }) {
  return (
    <div className="field">
      <label className="field__label" htmlFor="start-mode">When does looting start?</label>
      <select id="start-mode" className="input" value={draft.mode}
        onChange={(e) => onChange({ ...draft, mode: e.target.value as StartDraft['mode'] })}>
        <option value="now">Right away</option>
        <option value="countdown">Countdown from publishing</option>
        <option value="scheduled">At a set date and time</option>
        <option value="manual">When I press Commence Looting</option>
      </select>
      {draft.mode === 'countdown' && (
        <input aria-label="Minutes until start" className="input" type="number" min={1} inputMode="numeric"
          value={draft.minutes} onChange={(e) => onChange({ ...draft, minutes: e.target.value })} />
      )}
      {draft.mode === 'scheduled' && (
        <input aria-label="Start date and time" className="input" type="datetime-local"
          value={draft.at} onChange={(e) => onChange({ ...draft, at: e.target.value })} />
      )}
    </div>
  );
}
