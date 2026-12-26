import { HttpError } from '@/lib/prizes/rules';

const MAX_DELAY_MINUTES = 30 * 24 * 60;

/** A hunt with a start time waits for it; otherwise it waits only if the host must start it. */
export function isAwaitingStart(hunt: { startsAt: Date | null; manualStart: boolean }, now = new Date()): boolean {
  return hunt.startsAt ? hunt.startsAt > now : hunt.manualStart;
}

/** Reads `startInMinutes`, `startsAt` (ISO) or `manualStart` from a create request. None means live now. */
export function parseStartConfig(body: Record<string, unknown>, now = new Date()) {
  const { startInMinutes, startsAt, manualStart } = body;
  if (manualStart === true) return { manualStart: true, startsAt: null };

  const hasMinutes = startInMinutes !== undefined && startInMinutes !== null;
  if (!hasMinutes && !startsAt) return { manualStart: false, startsAt: null };

  const at = hasMinutes ? new Date(now.getTime() + Number(startInMinutes) * 60000) : new Date(String(startsAt));
  const minutes = (at.getTime() - now.getTime()) / 60000;
  if (!(minutes > 0 && minutes <= MAX_DELAY_MINUTES)) {
    throw new HttpError(400, 'The start time must be in the future, within 30 days');
  }
  return { manualStart: false, startsAt: at };
}
