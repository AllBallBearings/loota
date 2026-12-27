# Loota TODO List

## Phase 1 Handoff (prizes and multi-collection), 2026-12-24

Read this before continuing Phase 1 work. Spec: `docs/phase-1-prizes-and-collections-spec.md`.

### State

- Built on branch `codex/stabilize-web-ar`. Check `git log` / `git status` for whether it has been committed.
- Passing: lint, `tsc`, build, `tests/prize-rules.spec.ts`, `tests/prizes-api.spec.ts` (local Postgres), `tests/ar-tracking.spec.ts`, `tests/mobile-web-ar.spec.ts`. Chromium only.
- Not run: `tests/hunt-layout.spec.ts`, `tests/homepage-my-gps.spec.ts`, other browsers, a real phone with real GPS.
- `.claude/launch.json` and the `.DS_Store` change predate this work; leave them out of the commit.

### Family hunt changes, 2026-12-25 (override the spec)

- Host-Supplied cap is 50, not 15.
- Private hunts hide all prize codes until the hunt completes (`locked: true` until then).
- `POST /api/hunts/[huntId]/end` (`X-Admin-Key`) ends a private hunt early; button in the Host tab. Finished private hunts refuse further collects (`HUNT_OVER`).
- Winner is most coins (all loot if no coin pins), then who got there first. The grand prize skips players at the gift card limit. The studio defaults that limit to 1 when a prize tier is chosen.
- Completion releases held (`PENDING_REVIEW`) Host-Supplied prizes.
- Reset and delete need the admin key when the hunt has prizes.
- Removing a player through the website needs the admin key (otherwise anyone could rejoin as them and get their token). Joining under an ID that never joined is still possible until there is sign-in.

- Delayed start (branch `codex/delayed-start`): countdown, set time, or a Commence Looting button (`POST /api/hunts/[huntId]/start`, `X-Admin-Key`). The API sends no pins before the start. Needs migration `20261226000000_hunt_start`, applied to production before deploying. The iOS app has no waiting screen; it just sees no loot. Before the start the host can move, add and remove pins (Edit Pins; `GET`/`PUT /api/hunts/[huntId]/pins`). Prize pins can move but not be removed, and codes cannot be edited.
- Player welcome and themes: hosts can add a note (`hostNote`, 500 characters max) that players see in a welcome modal and on the join screen. Needs migration `20261227000000_hunt_host_note`, applied to production before deploying. Colors for both light and dark mode live in `shared/experience/design-tokens.json`.

Weekend run:

1. Deploy (steps below).
2. Home page: geolocation hunt, drop coin and gift card pins, Prizes & Limits, "Add a Gift Card Prize", one code or link per gift card pin, optional grand prize.
3. Share `https://<site>/hunt/<huntId>/play`. Play in the phone browser, not the iOS app. Allow location and motion.
4. One player per phone, normal (not private) tab, and keep it: the right to see a won code is stored in that browser.
5. If loot is left over: hunt page, Host tab, enter admin key, End Hunt.

### Before deploying (in this order)

- [ ] Set `PRIZE_ENCRYPTION_KEY` in Vercel (`openssl rand -base64 32`). Changing it later makes stored codes unreadable and voids player tokens.
- [ ] Set `ADMIN_ACCESS_KEY` (needed for Verified hunts in production; without it `/admin` is open).
- [ ] Run `npx prisma migrate deploy` against production. The Vercel build does not run it and the new code fails without it. The production database has not been touched.

### Blocker: do not hand out real gift cards yet

- [ ] There is no user authentication. Reset, delete and end now need the admin key on prize hunts, but: Every web host is the same hardcoded user ID (`a1b2c3d4-e5f6-7890-1234-000000000001` in `src/app/page.tsx` and `src/app/hunt/[huntId]/page.tsx`), and it is public. One person can still play twice from a second browser and win a second card. The "host cannot claim own verified prize" check is weak for the same reason. Needs real logins / per-user signed sessions (see Phase 2 below).

### Where the implementation differs from the spec

- Reveal needs an `X-Player-Token` header as well as `userId`, because user IDs are public in hunt payloads. The token comes from the first join (`playerToken`, hunt-wide) or from the collect response (`claimedPrize.revealToken`, one prize).
- New endpoints not in the spec: `POST /api/hunts/[huntId]/location` (heartbeat, web sends every 30s), `GET /api/hunts/[huntId]/my-prizes`.
- A prize pin with coordinates collected without GPS goes to `PENDING_REVIEW` at any tier. Other hard signals only hold Verified or Global prizes.
- Collecting auto-joins the hunt, so the participant cap cannot be skipped.
- A player who has claimed a prize cannot leave the hunt.
- A hunt with a claimed Verified prize cannot be reset.
- `/win` now requires `X-API-Key`, ignores client proof and returns 403 unless the server already has that player as winner.
- Speed check: soft "slow down" (>25 mph) only applies when the last breadcrumb is under 2 minutes old; >700 mph is a silent teleport flag. Collect radius is 100 ft plus GPS accuracy (`src/lib/anti-spoof.ts`).
- Verified and Global hunts require the admin key; the studio has a key field for Verified.

### Gaps and follow-ups

Clients
- [ ] iOS app (separate repo): send `lat`/`lng`/`accuracyMeters` on join and collect, send `X-API-Key` to `/win` if it calls it, store `playerToken`, show prize reveal, use `isExhausted` and `collectedByCurrentUser`. Today it treats a multi-collect pin as gone after the first collector (legacy `collectedByUserId`), and its GPS-less prize claims are held for review.
- [ ] Prize re-open only appears on the `/play` join and victory screens. No "My Prizes" view, nothing on the hunt command center.
- [ ] The web token lives only in localStorage and is not reissued on rejoin. A lost token means no re-open, and there is no support path. The web client does not store per-prize `revealToken`.
- [ ] "2 of 3 left" shows on the focused AR pin and the loot list, not on map markers.
- [ ] Studio offers one grand prize and no manual-handoff option (the API supports both).
- [ ] Unverified: after a refused collect (too far, too fast) the AR view may retry at once and repeat the message.

Server
- [ ] No review queue: `PENDING_REVIEW` Verified or Global prizes stay stuck.
- [ ] Desktop simulator claims on GPS hunts are always held, since it sends no location.
- [ ] IP check is distance only (>300 mi). No country or datacenter/VPN check.
- [ ] A hunt with leftover loot only completes if someone uses End Hunt. No automatic end date.
- [ ] `GLOBAL_PERSISTENT` has schema and collect handling only; no UI, never tried end to end.
- [ ] Gift card marketplace links in `src/lib/affiliate-partners.ts` are not affiliate-tagged.
- [ ] Unverified: deleting a user who has claimed a prize will likely fail on the foreign key.

Existing security issues seen but not fixed
- [ ] `DELETE /api/hunts/[huntId]` and `POST .../reset` are open for hunts without prizes.
- [ ] `GET /api/hunts/[huntId]/participants` returns full user records (phone, email, device ID) to anyone with the public API key.

### Running the database tests

Use a local database only; `.env` points at the remote Supabase one. `tests/prizes-api.spec.ts` skips unless `PRIZE_E2E=1` and `DATABASE_URL` is localhost.

```bash
# one-time: brew install postgresql@17 (already installed on the dev Mac)
export LC_ALL=en_US.UTF-8
BIN=/opt/homebrew/opt/postgresql@17/bin
$BIN/initdb -D /tmp/loota-pg -U loota
$BIN/pg_ctl -D /tmp/loota-pg -o "-p 54329 -k /tmp" -l /tmp/loota-pg.log start
$BIN/createdb -h localhost -p 54329 -U loota loota
export DATABASE_URL=postgresql://loota@localhost:54329/loota
npx prisma migrate deploy
PRIZE_E2E=1 API_KEY_SECRET=testkey NEXT_PUBLIC_API_KEY_SECRET=testkey \
  PRIZE_ENCRYPTION_KEY=$(openssl rand -base64 32) ADMIN_ACCESS_KEY=testadmin PLAYWRIGHT_PORT=3111 \
  npx playwright test tests/prizes-api.spec.ts --project=chromium
$BIN/pg_ctl -D /tmp/loota-pg stop
```

A separate port stops Playwright from reusing a dev server that is connected to the remote database.

---

## High Priority Features

### Real-time Pin Collection Updates

**Problem**: When a player collects loot, other players don't see it disappear immediately, leading to potential disputes over who collected it first.

**Solution**: Implement WebSocket system for real-time updates

- Add WebSocket server to Next.js app
- Broadcast pin collection events to all connected clients in the same hunt
- Update iOS client to connect to WebSocket and listen for `PIN_COLLECTED` events
- Server-side atomic operations already prevent race conditions
- Instant UI updates prevent user frustration

**Implementation Notes**:

- Server timestamp is authoritative (prevents disputes)
- Atomic database operations ensure first-come-first-served
- WebSocket broadcasts after successful collection
- iOS client immediately removes collected pins from map/UI

**Files to modify**:

- Create `lib/websocket.ts` for WebSocket manager
- Update `/api/hunts/[huntId]/pins/[pinId]/collect/route.ts` to broadcast
- iOS client WebSocket connection and event handling

---

### Guarding Against Hacking & Spoofing

**Problem**: Real-value prizes (especially in the public Global Hunt) incentivize GPS spoofing, bot farming, forged API requests, and self-claim/chargeback abuse.

**Strategy**: Layered defense-in-depth — stop casual spoofing with low-friction server-side checks in Phase 1, then add identity, coordinate-fuzzing, and device attestation before scaling real-money Global Hunt drops.

#### Phase 1 — Server-Side Telemetry & Sanity Checks
- [x] Record server-side GPS breadcrumbs (`lat`, `lng`, `accuracyMeters`, `timestamp`) on hunt join, periodic heartbeats, and `/collect`
- [x] Enforce server-side proximity radius verification on `/api/hunts/[huntId]/pins/[pinId]/collect` (with generous GPS accuracy buffer)
- [x] Analyze travel velocity from origin & between consecutive breadcrumbs against realistic foot / car / plane speed bounds
- [x] Differentiate UX responses: show a friendly *"Moving too fast — slow down to collect"* warning for normal speed-cap hits, but **silently** route hard cheat signals (teleportation, forged payloads) to `PENDING_REVIEW` so attackers don't get live feedback to tune bots
- [ ] Cross-check submitted GPS coordinates against Vercel's free IP geolocation headers (`x-vercel-ip-latitude`, `x-vercel-ip-longitude`, `x-vercel-ip-country`) and flag major discrepancies (>300 mi / wrong country) or datacenter/VPN IPs (partial: >300 mi distance flag done; country and datacenter/VPN checks not done)
- [x] Flag suspicious GPS telemetry (`accuracy === 0`, exact 6-decimal match to `pin.lat`/`pin.lng`, perfectly constant-speed straight-line paths)
- [x] Harden `/api/hunts/[huntId]/win` — remove placeholder `isValidWin = true` and derive hunt winners strictly server-side from verified collections
- [x] Block `hunt.creatorId` from claiming their own funded/verified prizes

#### Phase 2 — Global Hunt & Real-Money Protections
- [ ] Return fuzzy/coarse zones (~300m radius) for Global Hunt pins until the player's server-verified GPS is within range
- [ ] Require SMS / phone OTP verification before claiming Global Hunt prizes
- [ ] Enforce per-user Global Hunt prize cooldowns (e.g., max 1 Global gift card claim per 24h/week)
- [ ] Replace shared client-side `NEXT_PUBLIC_API_KEY_SECRET` with per-user signed session tokens / JWTs
- [ ] Add per-IP and per-user rate limiting on `/collect`, `/participants`, and prize reveal endpoints
- [ ] Add host chargeback/self-claim guardrails (daily funding caps for new host accounts, settlement hold before cash payouts)
- [ ] Add admin review queue in `/admin` to approve or reject `PENDING_REVIEW` prize claims

#### Phase 3 — Native Device & Physical Verification
- [ ] Integrate iOS **App Attest** and Android **Play Integrity** on native clients to block `curl`, emulators, and tampered devices
- [ ] Optional live AR/camera proof-of-presence check for high-value Global Hunt drops (`$50+`)

---

## Future Enhancements

## TODOs

[] -

---

## Minor Issues

<!-- Add small bugs and improvements here -->

---

## Completed Items

[✅] - Make captured loot colored red on the map - Updated MapComponent.tsx to show collected pins in red (#FF4444) instead of gold

<!-- Move completed items here for reference -->
