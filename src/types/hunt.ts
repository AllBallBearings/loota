export interface PinData {
  id: string;
  order?: number;
  lat?: number;
  lng?: number;
  distanceFt?: number;
  directionStr?: string;
  x?: number;
  y?: number;
  objectType?: string; // Type of loot object (coin, giftCard, etc.)
  collectedByUserId?: string;
  collectedByUser?: {
    id: string;
    name: string;
  };
  collectedAt?: string;
  maxCollections?: number | null;
  collectedCount?: number;
  isExhausted?: boolean;
  collectedByCurrentUser?: boolean;
  collections?: { userId: string; name: string; collectedAt: string }[];
}

export type PrizeTier = 'FOR_FUN' | 'HOST_SUPPLIED' | 'VERIFIED';

export interface PrizeSummary {
  pinId: string | null;
  title: string;
  brand: string | null;
  verificationLevel: string;
  totalCount: number;
  availableCount: number;
}

export interface ClaimedPrize {
  id: string;
  pinId: string | null;
  title: string;
  brand: string | null;
  verificationLevel: string;
  status: string;
  /** Won, but the code stays hidden until the hunt ends. */
  locked?: boolean;
  revealPayload?: { code?: string; pin?: string; claimUrl?: string; notes?: string };
  errorMessage?: string;
  revealToken?: string;
}

export interface HuntParticipationData {
  id: string;
  userId: string;
  user: {
    id: string;
    name: string;
  };
  joinedAt: string;
}

export interface HuntData {
  id: string;
  name?: string;
  /** Written by the host; shown to players when they join. */
  hostNote?: string | null;
  type: 'geolocation' | 'proximity';
  proximityRadiusFt?: number;
  creator?: {
    id: string;
    name: string;
  };
  pins: PinData[];
  participants: HuntParticipationData[];
  winnerContact?: {
    name?: string;
    phone?: string;
    email?: string;
  };
  creatorContact?: {
    name?: string;
    preferred?: string;
    phone?: string;
    email?: string;
  };
  isCompleted?: boolean;
  /** Waiting to start: `pins` is empty until then. */
  awaitingStart?: boolean;
  startsAt?: string | null;
  /** Server-computed, so a wrong phone clock cannot skew the countdown. */
  startsInMs?: number | null;
  manualStart?: boolean;
  pinCount?: number;
  completedAt?: string;
  winnerId?: string | null;
  prizeTier?: PrizeTier;
  maxParticipants?: number | null;
  collectionLimits?: { objectType: string; maxPerPlayer: number | null }[];
  prizes?: PrizeSummary[];
  winner?: {
    id: string;
    name: string;
  } | null;
}
