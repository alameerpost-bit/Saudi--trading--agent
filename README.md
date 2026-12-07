# Saudi Trading Agent v0.1

Arabic-first PWA frontend for the Saudi market, plus a Node.js/Express backend proxy for SAHMK market data.

## Current safety and data status

- The frontend is hosted separately on GitHub Pages.
- The backend reads the SAHMK API key only from `SAHMK_API_KEY` and the shared Argaam Sandbox application credential from `ARGAAM_API_KEY`.
- The backend does not connect to a brokerage account and has no order-submission endpoint.
- Automatic trading is disabled. No buy/sell entry signal should be generated from missing, stale, or unverified data.
- The frontend reads TASI market summary and watchlist quotes from the Render backend through `/api/market/summary` and `/api/quote/{symbol}`.

## Deploy the backend on Render

The backend files (`server.js` and `package.json`) are in the repository root. Do not set a Root Directory such as `backend`.

1. Create a Render **Web Service** and connect `alameerpost-bit/Saudi--trading--agent`.
2. Runtime: **Node**.
3. Root Directory: leave blank (repository root).
4. Build command: `npm install`.
5. Start command: `npm start`.
6. Add these environment variables in Render:
   - `SAHMK_API_KEY`: your private SAHMK API key.
   - `ARGAAM_API_KEY`: the single Argaam application credential for both approved Sandbox products (Market Data and Fundamentals).
   - `ALLOWED_ORIGIN`: `https://alameerpost-bit.github.io`.
   - Optional `SAHMK_BASE_URL`: defaults to `https://api.sahmk.sa/api/v1`.
7. Deploy and copy the public Render service URL.

## Backend endpoints

Replace `YOUR_RENDER_URL` with the deployed service URL:

- `YOUR_RENDER_URL/api/health` — backend status and whether the key is configured.
- `YOUR_RENDER_URL/api/health/provider` — performs a read-only authenticated SAHMK market-summary request and reports provider timestamp/delay status.
- `YOUR_RENDER_URL/api/market/summary` — market summary from SAHMK.
- `YOUR_RENDER_URL/api/quote/2222` — quote test for symbol 2222 (Saudi Aramco).
- `YOUR_RENDER_URL/api/argaam/company/2222` — read-only Argaam ticker-to-company identity lookup, explicitly on Tadawul (`marketId=3`).
- `YOUR_RENDER_URL/api/argaam/quote/2222` and `/api/argaam/fundamentals/2222?period=annual` — read-only Argaam Sandbox product checks. Fundamentals returns the raw provider payload plus a conservative `normalized` view; the normalized view is explicitly blocked from automated scoring until units and provider field definitions are verified.
- `YOUR_RENDER_URL/api/history/2222?interval=1d&from=2026-08-01&to=2026-11-05&limit=500` — read-only historical OHLCV test. SAHMK historical data requires Starter or higher; Free has no historical access. Intraday intervals are plan-limited.

A successful health response does not prove market-data access. Test the summary and quote endpoints separately and verify each provider timestamp and delayed/realtime flag.

## Security

- Never commit `.env`, API keys, passwords, or OTPs.
- Keep the SAHMK key only in Render Environment Variables.
- Do not put the key in frontend JavaScript, GitHub Pages, screenshots, or chat messages.
- Confirm the provider's current endpoint, response schema, data delay, and display permissions before using data for decisions.
- Do not add brokerage credentials or order execution to this project without a separate, explicit security review and user approval.


## Skills engine (11 skills)

The upstream Trader Skill pack is catalogued in `skills/registry.json`; source and compatibility notes are documented in `skills/SOURCE.md` and `skills/SAUDI_ADAPTATION.md`.

- `GET /api/skills` returns the 11-skill registry, Saudi-market readiness and safety flags.
- `POST /api/skills/screen` screens up to 500 caller-supplied Tadawul/SAR fundamentals records against 1–30 rules; this is a calculation endpoint, not a data feed or recommendation engine. Request JSON: `{ "companies": [...], "rules": [{"metric":"pe","op":"<=","value":20}], "rank": [] }`.
- `npm test` validates the registry and disabled execution safeguards.
- `src/saudi/safety.js` adds a fail-closed market-data quality gate and SAR position-sizing calculator; details: `skills/SAUDI_SAFETY_PRIMITIVES.md`.
- `src/saudi/screener.js` adds a deterministic Tadawul fundamentals screener with SAR/Tadawul checks, dated source metadata, missing-metric handling and ranking; details: `skills/SAUDI_SCREENER.md`.
- `src/saudi/analyst.js` compares caller-supplied Saudi quarterly statements year over year, calculates growth and margins, and rejects stale or mismatched periods; details: `skills/SAUDI_ANALYST.md`. It is calculation-only and is not connected to a Saudi fundamentals feed.
- GitHub Actions workflow `.github/workflows/saudi-skills-tests.yml` pins npm 10.9.2, generates and commits `package-lock.json` once on the integration branch, then installs the committed dependency tree with `npm ci` and runs `npm test` on the integration branch and pull requests.
- Saudi financial data source assessment: `skills/SAUDI_DATA_SOURCES.md` documents SAHMK plan limits and the separate Argaam Fundamentals Sandbox access requirements; no live fundamentals adapter is enabled yet.
- All skills remain disabled pending Saudi-specific adapters and tests. US-only tax, 13F and Congress-disclosure logic is not applied to Tadawul.
- Brokerage order submission and automatic execution remain disabled. No new Render secrets are required.
