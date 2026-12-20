# Loota (Next.js)

Next.js app that powers Loota’s AR treasure hunts. It provides the web hunt viewer and creator experience, proximity/map hunt stages, loot tracking, and lightweight admin tools for resetting hunts and sharing invite links.

## What it does
- Hunt viewer: See hunt metadata, progress, and completion state in a modern, responsive layout.
- Proximity and map stages: Render proximity hunts (radar-style circle with markers) or geolocation hunts (map pins) depending on hunt type.
- Loot locations list: Summaries of pins with collected/available state and deep-link highlighting.
- Sharing and joining: Share links, join a hunt as a player, and view participants.
- Hunt management: For creators, reset loot or clear participants from the UI.
- Completion banner: Celebratory summary when all loot is collected, including leader stats and timestamps.

## Tech stack
- Next.js 15 (App Router) with React 18
- Tailwind 4 (via PostCSS) for styling plus custom globals
- Prisma + @prisma/client for data access
- Playwright for end-to-end tests
- TypeScript everywhere

## Key directories
- `src/app/` — App Router routes (UI pages and API handlers under `app/api`).
- `src/components/` — Reusable UI: map/proximity containers, loot lists, buttons, icons, etc.
- `src/lib/` — Helpers and shared utilities.
- `prisma/` — Prisma schema and generated client (run `prisma generate` before build).
- `tests/` — Playwright E2E suites.
- `public/` — Static assets.

## Environment
Create `.env.local` at the repo root with values your backend expects. Common keys:
```
API_KEY_SECRET=your-api-key
DATABASE_URL=your-database-url
```
(Add any other service keys your deployment requires.)

## Running locally
```bash
npm install
npm run dev
# visit http://localhost:3000
```

## Build and test
```bash
npm run build   # prisma generate + next build
npm run start   # production server
npm run lint    # lint with Next.js config
npm run test:e2e  # Playwright tests
```

## Checking web AR on a phone

Open `/ar-lab` on an HTTPS deployment of the branch. It uses the hunt player’s tracking code with test loot and does not submit prize claims. Allow camera and motion access, plus precise location for GPS tests. Check the provider badge after startup, since a device can fall back to Gyro Fusion.

1. Choose **Proximity Ring** and launch **8th Wall**. Stand in a well-lit area with recognizable features and hold the phone upright. If the HUD shows **Manual north**, face north and choose **Align → Re-Sync GPS & Map**. The first coin is 12 ft north of the start.
2. Pick a stationary landmark behind the coin. Turn away and back, step sideways a meter, then return to the starting mark. Look for parallax during the sidestep and check that the coin returns to the same sightline. The radar should turn with the camera.
3. Cover the camera briefly. When tracking reports limited quality, the player should pause collection and hide the loot. Uncover the lens and aim at the same scene to recover. Check that no claim went through during the interruption.
4. Try **GPS Local Lock** outdoors. Walk toward the distant pin and check **AR Tools** for the locked count. Inside 15 m, the pin should stay in the local scene even after turning away. After the initial compass settles, automatic corrections only move distant pins. **Align → Re-Sync GPS & Map** deliberately rebuilds placement and resets test loot in the lab. Live hunts retain claims.
5. Repeat on iPhone Safari and Android Chrome. Record the device, browser, provider, FPS, GPS accuracy and whether the error is an initial bearing offset or movement after placement.

Gyro Fusion estimates forward steps from motion sensors. Walking sideways or backward and long walks can introduce drift. The automated checks replay poses and simulated sensor inputs. Physical camera tracking needs the walking test above.

## Notes for contributors
- App uses the App Router; UI lives in `src/app`, not `pages`.
- API routes sit under `src/app/api`, including the client proxy at `api/client/hunts/[huntId]`.
- Styling leans on global CSS plus Tailwind; prefer existing tokens/variables in `globals.css`.
- Proximity/map components expose imperative APIs via refs; check `ProximityComponent` and `MapContainer` before adding new stages.
