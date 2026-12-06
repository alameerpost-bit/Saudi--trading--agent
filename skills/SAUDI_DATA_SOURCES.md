# Saudi market data source assessment

Last reviewed: 2026-12-05

This document records documented source capabilities. Documentation is not proof that this project's account is entitled to an endpoint or that a request succeeds.

## SAHMK

Official API base: `https://api.sahmk.sa/api/v1`

Authentication uses the server-side `X-API-Key` header.

Documented capabilities:
- Single-stock quotes: `GET /quote/{symbol}/`. The Free and Starter plans return delayed prices (about 15 minutes); Pro+ is documented for real-time prices.
- Financial statements: `GET /financials/{symbol}/`, documented as Starter+.
- The financials API supports `type=income|balance|cashflow|all`, `period=annual|quarterly|auto`, and historical windows. The documentation notes that Starter should explicitly request annual data; quarterly data may return `403 PLAN_LIMIT` when not entitled.
- Real-time stock WebSocket is documented as Pro+.

References:
- https://www.sahmk.sa/en/developers/docs/getting-started
- https://www.sahmk.sa/en/developers
- https://www.sahmk.sa/en/developers/pricing

Project implication: the existing Free/Starter delayed quote access is not a real-time source. Do not mark data as real-time based on retrieval time. Do not request quarterly financials unless the account entitlement is confirmed. No WebSocket or financial-statement integration is enabled by this change.

## Argaam Sandbox shared credential and product adapters

Both approved Sandbox products use the same application-level `apikey` credential stored only in Render as `ARGAAM_API_KEY`. The backend uses one shared HTTP client and keeps Market Data and Fundamentals endpoint paths logically separate. Do not create a second environment variable unless Argaam confirms that the products require separate credentials.

For every Tadawul company and TASI market-data request, explicitly pass `marketId=1`. Argaam documents `marketId=1` as Saudi Tadawul; `marketId=3` is the consolidated GCC view and must not be used for Saudi-only analysis. This applies to company identity, quotes, intraday/history, company lists and market summary. The lookup should be performed before relying on numeric company IDs returned from other market contexts.

## Argaam Fundamentals Layer

Official Sandbox base: `https://api-sandbox.argaam.com`

Official Production base: `https://api.argaam.com`

Authentication is documented through an `apikey` request header (or query parameter; the header is preferred). The financial endpoints include:
- `GET /api/v1.1/companies/{stockSymbol}/financials`
- `GET /api/v1.1/companies/{stockSymbol}/financials/history`

The documented `marketId` for Tadawul main market is `1`; the default `3` is not safe to assume for this project. The standard response envelope includes `success`, `apiVersion`, `timestamp`, `requestId`, `data`, `meta` and `rateLimit`.

References:
- https://developer.argaam.com/fundamentals-overview
- https://developer.argaam.com/apis/fundamentals-layer-api-sandbox-v1/versions/6df307f2-7eaf-4885-847f-c59d9ce4f0bb
- https://developer.argaam.com/getting-started

Argaam exposes separate Sandbox products for Market Data and Fundamentals, but the application credential created for the app is shared across the two approved products in this integration. Sandbox and Production remain separate environments and credentials. Both product adapters use the same `ARGAAM_API_KEY` header value; product-specific access is still verified by endpoint response, not inferred solely from key presence.

## Integration gate

Before writing a live adapter:
1. Activate the Fundamentals Layer API Sandbox product in the Argaam developer portal and create/use its application credential.
2. Confirm the exact product-specific key and endpoint with a harmless read-only request for symbol `2222`, explicitly passing `marketId=1`.
3. Capture a redacted response sample (remove keys and personal data) to establish actual financial field names, units, fiscal-period labels, publication timestamps and restatement behavior.
4. Map only fields confirmed in that response into `analyzeSaudiQuarterlyResults`; reject unknown or incomplete mappings.
5. Keep the provider behind a server-side environment variable and add mocked tests before any live request is enabled.

No credentials are stored in the repository. No provider request, order, or production deployment is added by this assessment.


## Argaam Fundamentals normalization (read-only)

The backend exposes the original Argaam response unchanged under `data` and adds a conservative `normalized` view using `src/saudi/argaam-fundamentals.js`. Values are mapped by statement tab to avoid collisions between identically named fields. Ambiguous cash-flow `Net Income` is retained under `netIncomeLabelReported` and is never reclassified. Suspicious zero per-share values are changed to `null` only when reported earnings and share count are positive; no EPS or book value is fabricated. The normalized output declares `usableForAutomatedFundamentalScoring: false` until units, accounting definitions, and period comparability are verified. This adapter is read-only and does not generate recommendations.
