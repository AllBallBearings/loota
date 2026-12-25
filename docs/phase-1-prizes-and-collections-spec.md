# Phase 1 Technical Spec: Prizes, Multi-Collection Limits & Anti-Spoofing Foundation

> **Status (2026-12-24):** implemented, with deviations. See "Phase 1 Handoff" in [TODO.md](../TODO.md) before relying on this spec.

## 1. Goals & Scope

Phase 1 introduces **in-app gift card prize release**, **per-pin multi-collection & per-player collection limits**, **private hunt participant caps**, **affiliate gift card sourcing**, and **baseline server-side GPS/IP anti-spoofing**—while laying down a schema that supports the **Global Hunt**, **Stripe + Gift Card APIs (Phase 2)**, and **Cash/Venmo payouts (Phase 3)** without future rewrites.

### Core Product Rules
1. **Free to Play:** Players always play for free; monetization lives on the host/sponsor side.
2. **Gift Cards First:** Coins tally toward a Hunt's Grand Prize gift card (or Global leaderboard points); `giftCard` pins award instant gift card prizes on collection.
3. **Private Hunt Tiers:**
   - `FOR_FUN` (No Prize): Unlimited participants, free, clearly badged *"No Loota-verified prize."*
   - `HOST_SUPPLIED` (Unverified creator-pasted gift card code/link): Capped at **15 participants** by default (`Hunt.maxParticipants = 15`), badged *"Host-Supplied (Unverified)."* Upgradeable in-place once Verified funding is added in Phase 2.
   - `VERIFIED` (Admin/Sponsor in Phase 1; Escrow-funded via Stripe + Gift Card API in Phase 2): Unlimited participants, badged **"Verified Prize."**
4. **Flexible Collection Limits:**
   - **Per-Pin Capacity (`Pin.maxCollections`):** Allow e.g. `3` unique players to collect the same gift card pin, while guaranteeing no single player can collect that same pin more than once.
   - **Per-Hunt / Per-Type Player Caps (`HuntCollectionLimit`):** Allow e.g. 5 gift cards in a hunt where each player can collect at most `1` or `2` gift cards total, while `coin` pins remain unlimited (`null`).

---

## 2. Prisma Schema Changes (`prisma/schema.prisma`)

### 2.1 New Enums

```prisma
enum HuntMode {
  PRIVATE_RACE
  GLOBAL_PERSISTENT
}

enum HuntPrizeTier {
  FOR_FUN
  HOST_SUPPLIED
  VERIFIED
}

enum PrizeFulfillmentType {
  CREATOR_CODE       // Phase 1: encrypted code or claim URL pasted by host/admin
  AGGREGATOR_PAYOUT  // Phase 2/3: Tremendous / Tango / Giftbit (gift cards + Venmo/PayPal)
  MERCHANT_VOUCHER   // Phase 3: signed single-use QR voucher for local sponsors
  MANUAL_HANDOFF     // Legacy fallback (host phone/email)
}

enum PrizeVerificationLevel {
  UNVERIFIED
  ADMIN_VERIFIED
  ESCROW_FUNDED
  MERCHANT_VERIFIED
}

enum PrizeStatus {
  DRAFT
  AVAILABLE
  CLAIMED
  PENDING_REVIEW
  FULFILLED
  EXPIRED
  REFUNDED
}
```

### 2.2 Updates to `Hunt`

```prisma
model Hunt {
  // ...existing fields...
  mode              HuntMode              @default(PRIVATE_RACE)
  prizeTier         HuntPrizeTier         @default(FOR_FUN)
  maxParticipants   Int?                  // null = unlimited; defaults to 15 for HOST_SUPPLIED

  collectionLimits  HuntCollectionLimit[]
  pinCollections    PinCollection[]
  prizes            Prize[]
  locationLogs      PlayerLocationLog[]
}
```

### 2.3 Updates to `Pin`

```prisma
model Pin {
  // ...existing fields...
  // Note: collectedByUserId & collectedAt remain temporarily for backward compatibility
  // with single-claim legacy clients, populated on first collection.
  maxCollections    Int?            @default(1) // 1 = single-claim, N = N unique collectors, null = unlimited
  collectedCount    Int             @default(0) // Atomically incremented on each PinCollection

  collections       PinCollection[]
  prizes            Prize[]         // 1 Prize row per claimable reward unit (e.g. 3 rows for maxCollections=3)
}
```

### 2.4 New `PinCollection` Model (Source of Truth for Collections)

Replaces the 1-to-1 `Pin.collectedByUserId` limitation so a single pin can be collected by up to `N` unique players, while preventing any player from collecting the same pin twice.

```prisma
model PinCollection {
  id              String   @id @default(uuid()) @db.Uuid
  pinId           String   @db.Uuid
  huntId          String   @db.Uuid
  userId          String   @db.Uuid
  collectedAt     DateTime @default(now())

  // Phase 1 Anti-Spoofing Telemetry Snapshot
  lat             Decimal?
  lng             Decimal?
  accuracyMeters  Float?
  distanceToPinFt Float?
  computedSpeedMph Float?
  ipCountry       String?
  ipDistanceMiles Float?
  flaggedReason   String?

  pin             Pin      @relation(fields: [pinId], references: [id], onDelete: Cascade)
  hunt            Hunt     @relation(fields: [huntId], references: [id], onDelete: Cascade)
  user            User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  claimedPrize    Prize?

  @@unique([pinId, userId]) // Guarantees no single player can collect the same pin twice
  @@index([huntId, userId])
  @@index([pinId])
}
```

### 2.5 New `HuntCollectionLimit` Model

Controls how many items of a given `objectType` (or overall `"*"`) a single player may collect within a hunt.

```prisma
model HuntCollectionLimit {
  id           String  @id @default(uuid()) @db.Uuid
  huntId       String  @db.Uuid
  objectType   String  // "giftCard", "coin", or "*" (overall cap across all pin types)
  maxPerPlayer Int?    // null = unlimited

  hunt         Hunt    @relation(fields: [huntId], references: [id], onDelete: Cascade)

  @@unique([huntId, objectType])
}
```

**Examples:**
- *5 gift cards in a hunt, max 1 per player; 100 coins, unlimited:*
  - `{ objectType: "giftCard", maxPerPlayer: 1 }`
  - `{ objectType: "coin", maxPerPlayer: null }` (or omitted)
- *1 gift card pin allowing 3 unique winners:*
  - `Pin.maxCollections = 3`
  - `PinCollection @@unique([pinId, userId])` blocks duplicate claims by the same player
  - 3 `Prize` rows linked to `pinId` ensure each of the 3 unique collectors receives their own gift card code.

### 2.6 New `Prize` Model (Future-Proof Ledger & Reward Unit)

Each `Prize` row represents **one claimable reward unit** attached to either a `Hunt` (grand prize on hunt completion) or a `Pin` (instant bounty on pin collection).

```prisma
model Prize {
  id                     String                 @id @default(uuid()) @db.Uuid
  huntId                 String                 @db.Uuid
  pinId                  String?                @db.Uuid // null => Hunt Grand Prize; non-null => Instant Pin Bounty
  rewardGroupId          String?                @db.Uuid // Groups identical multi-slot rewards (e.g. 3 x $10 Starbucks)

  title                  String                 // e.g. "$25 Starbucks Gift Card"
  brand                  String?                // e.g. "Starbucks", "Target", "Visa"
  fulfillmentType        PrizeFulfillmentType   @default(CREATOR_CODE)
  verificationLevel      PrizeVerificationLevel @default(UNVERIFIED)
  status                 PrizeStatus            @default(AVAILABLE)

  // Encrypted secret payload (AES-256-GCM): JSON { code?, pin?, claimUrl?, notes? }
  // NEVER returned in public hunt payloads; decrypted only for claimedByUserId when FULFILLED/CLAIMED.
  encryptedPayload       String?

  // Future-proof financial ledger fields (all integer cents, used in Phase 2/3)
  currency               String                 @default("USD")
  faceValueCents         Int?
  platformFeeCents       Int?
  totalChargedCents      Int?
  stripePaymentIntentId  String?                @unique
  externalOrderId        String?                @unique // Idempotency key for Tremendous/Tango

  // Claim & Lifecycle
  claimedByUserId        String?                @db.Uuid
  pinCollectionId        String?                @unique @db.Uuid
  claimedAt              DateTime?
  fulfilledAt            DateTime?
  expiresAt              DateTime?
  reviewNote             String?

  createdAt              DateTime               @default(now())
  updatedAt              DateTime               @updatedAt

  hunt                   Hunt                   @relation(fields: [huntId], references: [id], onDelete: Cascade)
  pin                    Pin?                   @relation(fields: [pinId], references: [id], onDelete: Cascade)
  claimedByUser          User?                  @relation("ClaimedPrizes", fields: [claimedByUserId], references: [id])
  pinCollection          PinCollection?         @relation(fields: [pinCollectionId], references: [id])

  @@index([huntId, status])
  @@index([pinId, status])
  @@index([claimedByUserId])
}
```

### 2.7 New `PlayerLocationLog` Model (Lightweight Anti-Spoofing Breadcrumbs)

```prisma
model PlayerLocationLog {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @db.Uuid
  huntId         String   @db.Uuid
  eventType      String   // "JOIN" | "HEARTBEAT" | "COLLECT"
  lat            Decimal
  lng            Decimal
  accuracyMeters Float?
  ipLat          Float?
  ipLng          Float?
  ipCountry      String?
  recordedAt     DateTime @default(now())

  user           User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  hunt           Hunt     @relation(fields: [huntId], references: [id], onDelete: Cascade)

  @@index([userId, huntId, recordedAt])
}
```

---

## 3. Core Flows & API Changes

### 3.1 Secret Encryption Utility (`src/lib/prize-crypto.ts`)
- Uses Node `crypto` **AES-256-GCM** with a 32-byte server-only env var `PRIZE_ENCRYPTION_KEY`.
- Format: `v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>` (version prefix enables key rotation later).
- `encryptPrizePayload(payload)` runs on prize creation; `decryptPrizePayload(encrypted)` runs only after verifying `prize.claimedByUserId === requestingUserId` and `prize.status` is `CLAIMED` or `FULFILLED`.

### 3.2 Hunt Creation & Affiliate Shelf (`POST /api/hunts` + Creation UI)
- Accept optional `prizeTier`, `collectionLimits` (array of `{ objectType, maxPerPlayer }`), per-pin `maxCollections`, and `prizes` (grand prize or per-pin codes/claim URLs).
- Enforce tier rules server-side:
  - If `prizeTier === "HOST_SUPPLIED"`, default `maxParticipants = 15` (cap at 15 unless caller is an admin creating a `VERIFIED` hunt).
  - If any `Prize` is attached with `CREATOR_CODE`, encrypt `payload` immediately before storing.
  - Validate that for any pin with attached `Prize` rows, `pin.maxCollections` matches (or is `>=`) the number of attached prizes.
- **Affiliate Shelf (`src/lib/affiliate-partners.ts`):**
  - Static config of gift card marketplace affiliate links (e.g., GiftCards.com, eGifter) rendered in the *"Add a Gift Card Prize"* drawer with a *"Need a gift card? Buy one here →"* button and clear instructions to paste the e-gift code or claim URL back into Loota.

### 3.3 Joining a Hunt (`POST /api/hunts/[huntId]/participants`)
- Enforce `Hunt.maxParticipants` atomically:
  - If `hunt.maxParticipants !== null` and existing participant count `>= hunt.maxParticipants` (and user is not already a participant), return `409 Conflict` with `{ code: "HUNT_FULL", maxParticipants }`.
- Accept optional initial `{ lat, lng, accuracyMeters }` and record a `JOIN` row in `PlayerLocationLog` (establishing the player's origin point for velocity analysis).

### 3.4 Collecting a Pin (`POST /api/hunts/[huntId]/pins/[pinId]/collect`)
Accepts `{ collectedByUserId, lat?, lng?, accuracyMeters?, capturedAt? }`.

Inside a **Prisma interactive transaction (`prisma.$transaction`)**:
1. **Verify entities & self-claim guard:**
   - Ensure hunt, user, and pin exist.
   - If pin has a `VERIFIED` prize and `hunt.creatorId === collectedByUserId`, block with `403` (`CREATOR_CANNOT_CLAIM_VERIFIED`).
2. **Enforce Per-Pin Uniqueness:**
   - Check if `PinCollection` already exists for `(pinId, collectedByUserId)` → return `409` (`ALREADY_COLLECTED_BY_USER`).
3. **Enforce Per-Hunt / Per-Type Player Limits:**
   - Query `HuntCollectionLimit` for `huntId` matching `pin.objectType` and `"*"`.
   - Count user's existing `PinCollection` rows in `huntId` (for `pin.objectType` and overall).
   - If at or above `maxPerPlayer`, return `409` with `{ code: "PLAYER_TYPE_LIMIT_REACHED", objectType, maxPerPlayer }`.
4. **Anti-Spoofing Evaluation (`src/lib/anti-spoof.ts`):**
   - Compute distance from `(lat, lng)` to `(pin.lat, pin.lng)` (allow generous `proximityRadiusFt + accuracyMeters` buffer).
   - Fetch most recent `PlayerLocationLog` for `(userId, huntId)` and compute travel speed (mph).
   - Read Vercel headers (`x-vercel-ip-latitude`, `x-vercel-ip-longitude`, `x-vercel-ip-country`) and compute IP-to-GPS distance.
   - Check telemetry sanity (`accuracyMeters === 0`, exact 6-decimal match to pin).
   - **Action:**
     - Normal car/fast movement on Private Hunt → return `422` (`MOVING_TOO_FAST`) with friendly message (*"Slow down to collect loot!"*) without banning.
     - Hard spoof signal on a **Global / Verified** prize → still allow collection record OR hold prize in `PENDING_REVIEW` silently (do not expose which heuristic fired).
5. **Atomic Capacity Increment:**
   - Execute conditional update on `Pin`:
     - If `pin.maxCollections !== null`: `UPDATE Pin SET collectedCount = collectedCount + 1 WHERE id = pinId AND collectedCount < maxCollections` (via raw or conditional `updateMany`). If `count === 0`, return `409` (`PIN_EXHAUSTED`).
     - Update legacy `collectedByUserId`/`collectedAt` if currently `null`.
6. **Insert `PinCollection` + `PlayerLocationLog` (`COLLECT`).**
7. **Atomic Instant Pin Prize Claim (if pin has `AVAILABLE` prizes):**
   - Select one `Prize` where `{ pinId, status: "AVAILABLE", claimedByUserId: null }`.
   - Update atomically to `claimedByUserId = collectedByUserId`, `pinCollectionId`, `claimedAt = now`, and `status = isHardFlagged ? "PENDING_REVIEW" : "FULFILLED"`.
8. **Hunt Completion Check (`PRIVATE_RACE` only):**
   - Never auto-complete `GLOBAL_PERSISTENT` hunts.
   - For `PRIVATE_RACE`, check if all pins with `maxCollections != null` have `collectedCount >= maxCollections`.
   - If exhausted, rank players by `PinCollection` count (prioritizing `coin` pins if configured, or total collections) with earliest final-collection tiebreaker, mark `Hunt.isCompleted = true`, `winnerId`, and atomically assign any `AVAILABLE` hunt-level Grand Prize (`pinId: null`) to `winnerId`.
9. **Response:**
   - Return `{ pinId, collectedCount, maxCollections, remainingOnPin, huntCompleted, winnerId, claimedPrize }` where `claimedPrize` includes the decrypted code/link *only* if `status === "FULFILLED"` (otherwise `{ status: "PENDING_REVIEW" }`).

### 3.5 Reading Hunt State (`GET /api/hunts/[huntId]` & `GET /api/client/hunts/[huntId]`)
- **Never** include `Prize.encryptedPayload` in hunt GET responses.
- Include safe prize metadata (`title`, `brand`, `verificationLevel`, `status`, `availableCount`, `totalCount`) and `collectionLimits`.
- For each `Pin`, return `maxCollections`, `collectedCount`, `collectedByCurrentUser` (when `userId` query param is passed), and `isExhausted`.
- Add a dedicated **`GET /api/prizes/[prizeId]/reveal?userId=...`** endpoint so winners can re-open their claimed gift card code/claim link anytime from the Victory screen or a "My Prizes" view.

### 3.6 Hunt Reset (`POST /api/hunts/[huntId]/reset`)
- Update reset handler to also clear `PinCollection` rows, reset `Pin.collectedCount = 0`, clear `PlayerLocationLog`, and reset `Prize` rows back to `AVAILABLE` (`claimedByUserId = null`, `pinCollectionId = null`, `claimedAt = null`, `fulfilledAt = null`).

---

## 4. Provider Abstraction (Ready for Phase 2 & 3)

Create `src/lib/prizes/provider.ts`:

```ts
export interface PrizeReleaseResult {
  status: "FULFILLED" | "PENDING_REVIEW" | "FAILED";
  externalOrderId?: string;
  revealPayload?: {
    code?: string;
    pin?: string;
    claimUrl?: string;
    notes?: string;
  };
  errorMessage?: string;
}

export interface PrizeProvider {
  readonly type: PrizeFulfillmentType;
  release(prize: Prize, winner: User): Promise<PrizeReleaseResult>;
}
```

- **Phase 1 implements:** `CreatorCodeProvider` (decrypts `encryptedPayload` and returns it immediately) and `ManualHandoffProvider` (returns creator contact info).
- **Phase 2 drops in:** `TremendousProvider` (calls Tremendous API with `idempotencyKey = prize.id` after Stripe Checkout funded the prize).
- **Zero changes** required to `/collect`, `PinCollection`, or the Victory/Claim UI when adding Phase 2/3 providers.

---

## 5. UI Updates (Phase 1)

1. **Hunt Creation (`/create` / `/admin`):**
   - Tier selector: *For Fun (Unlimited)* vs. *Add a Gift Card Prize (Up to 15 players)* (+ *Verified* option for Admins).
   - **Affiliate Shelf:** *"Buy a digital gift card"* links right inside the prize form.
   - **Collection Limits controls:**
     - Per-hunt limit: *"Max gift cards per player"* (e.g., `1`, `2`, or `Unlimited`) + *"Max coins per player"* (default: `Unlimited`).
     - Per-pin quantity: *"How many unique players can collect this pin?"* (default `1`; when set to `3` on a gift card pin, lets the host paste 3 codes/claim links).
2. **Player AR / Map View (`MobileHuntPlayer.tsx`):**
   - Hide or dim a pin once the current player has already collected it (`collectedByCurrentUser`) *or* hit the hunt's per-player limit for that `objectType`.
   - Show badge on multi-collect pins (e.g., *"2 of 3 left"*).
   - On instant `giftCard` pin collection or Hunt Victory, render the **Prize Reveal Card** (copyable code / 1-tap claim link button, plus badge showing *Verified* vs. *Host-Supplied*).

---

## 6. Backward Compatibility & Implementation Order

1. **Migration:** Add new tables/columns with safe defaults (`mode = PRIVATE_RACE`, `prizeTier = FOR_FUN`, `maxCollections = 1`, `collectedCount = 0`). Backfill `PinCollection` and `Pin.collectedCount = 1` for any existing pins where `collectedByUserId IS NOT NULL`.
2. **Backend Core:** `prize-crypto.ts`, `anti-spoof.ts`, `PrizeProvider` interface, updated `/participants`, `/collect`, `/reset`, and `/prizes/[prizeId]/reveal`.
3. **UI + Affiliate Shelf:** Hunt creation prize/limit controls + Victory/Claim Prize Reveal card.
4. **Tests:** Add Playwright E2E coverage for:
   - Multi-collect pin (`maxCollections = 3` → 3 unique players succeed, same player retrying gets `409`, 4th player gets `409`).
   - Per-player type cap (`maxPerPlayer = 1` on `giftCard`, unlimited on `coin`).
   - Private hunt `maxParticipants = 15` enforcement.
   - Encrypted gift card reveal only to the winning/claiming user.
