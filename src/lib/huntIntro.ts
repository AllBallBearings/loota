/** Which hunts this browser has published or already had explained. */
const introKey = (huntId: string) => `loota:intro-seen:${huntId}`;

export function hasSeenIntro(huntId: string): boolean {
  try {
    return localStorage.getItem(introKey(huntId)) !== null;
  } catch {
    return false;
  }
}

export function markIntroSeen(huntId: string) {
  try {
    localStorage.setItem(introKey(huntId), '1');
  } catch {
    // Private browsing: the intro simply shows again next time.
  }
}
