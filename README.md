# STATE/WARS — India's Knowledge Arena

A mobile-first state-vs-state knowledge duel built for Cloudflare Workers. Five categories, five questions, eight seconds per question. Players self-select a state or Union Territory and compete in live ranked duels, private rooms, or unranked practice runs.

## Deploy without a local terminal

Use the included **[BROWSER-DEPLOY.md](BROWSER-DEPLOY.md)**. It walks through extracting this package, uploading its contents to GitHub in a browser, connecting the repository to Cloudflare Workers Builds, and verifying a live multiplayer duel. No local Node.js, terminal, Wrangler CLI, or local build is required.

**Important:** this is a Cloudflare **Worker + Durable Object** application. Do not upload it as a static Cloudflare Pages site. Live matchmaking and ranked results are coordinated by a Durable Object.

## Product decisions

- **Live matchmaking is real.** A Cloudflare Durable Object coordinates a shared queue and WebSocket matches. No fake bots or seeded leaderboard rows.
- **The server owns the answer key.** Browsers receive prompts and choices only. The Durable Object checks answers, applies the timer and speed bonus, advances rounds and records completed ranked matches.
- **Five balanced rounds.** Every duel draws one question from each of geography, history, culture, science and general knowledge.
- **36 self-selected teams.** The roster contains 28 states and 8 Union Territories. Team choice is self-reported for fun; it does not verify residence or identity.
- **Ranked and unranked modes.** Quick Match and Private Duel update the season table. Practice Run does not.
- **No invented rankings.** Until matches have been played, leaderboards display an empty state.
- **No account or personal profile system.** A random anonymous player ID and local display name are stored in the browser's localStorage.

## Scoring

- Correct answer: 100 points.
- Speed bonus: up to 40 additional points, declining linearly over the 8-second round.
- Incorrect answer or timeout: 0 points.
- Each state's totals aggregate the points earned by players who chose that state. They are game statistics, not a measure of a state's population, education or intelligence.

## Project layout

```text
.
├── BROWSER-DEPLOY.md
├── README.md
├── package.json
├── wrangler.jsonc
├── public/                 # Browser UI, styles, icons, social card
├── src/
│   ├── arena.js            # Durable Object: queue, room codes, matches, scoring, rankings
│   ├── questions.js        # Server-only 60-question bank (12 per category)
│   └── worker.js           # Worker routing + static assets
└── test/                   # Matchmaking and question-bank tests
```

## Verification

Cloudflare Workers Builds runs `npm run verify` before deploying. It executes the six Node tests and checks JavaScript syntax. The Worker deployment is performed by `npm run deploy` via Wrangler inside Cloudflare's build environment.

## Operational notes

This is a first release, not a hardened public tournament service. Matchmaking and score mutation are server-side, but state/team choice and anonymous player IDs are not identity-verified. A determined user can create multiple browser profiles. Before a large public campaign, add per-IP / per-player rate limits, abuse reporting, moderation controls, retention limits, and operational alerts. The global arena currently uses one Durable Object instance to keep a single queue and scoreboard coherent; this is intentionally simple for an early launch and should be sharded if sustained traffic grows beyond one coordinator's comfortable capacity.
