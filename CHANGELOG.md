# Changelog

## 0.9.0 (2026-12-22)

Fixes the four n8n community-node verification findings on 0.8.1.

- **Authentication selector (new node version 2).** New nodes are created as node version 2, which adds an **Authentication** selector: **API Key (Card-Paid)**, **None (Free)** (default) or **Wallet**. Only the credential for the chosen method is shown and used, so the node uses one credential at a time.
- **Resource selector.** The six operations are grouped under **Resource**: **Search** (Free Search, News Search, Search and Read) and **Page** (Extract Page, Render Page, Screenshot). Operation values are unchanged, so expressions and stored parameters keep working.
- **Existing workflows keep working.** The node is now versioned (versions 1 and 2, default 2). Workflows saved with node version 1 keep the original flat Operation list and the original behavior (API key if set, else wallet if set, else free relay).
- Operation options are alphabetized by name (version 1 list and each version 2 resource).
- The card-paid API key credential display name is now **AgentSearch Card-Paid API** (was "AgentSearch API Key (card-paid)"). The credential name `agentSearchApiKeyApi` is unchanged, so saved credentials keep working.
- Dev only: `@n8n/node-cli` and the default `eslint.config.mjs` so `npx @n8n/node-cli lint` runs locally. Three unused `_omit` variables removed. The client tag is `n8n-nodes-agentsearch/0.9.0`.

## 0.8.1 (2026-12-05)

- **Card key first when the free tier runs out.** The free-limit errors (search, news, search and read, screenshot, the extract/render allowance, and the "no wallet" message) now list the card-paid API key as the first, easiest option (no crypto wallet needed) and the wallet (x402, USDC on Base) as the second. The card link carries a conversion marker (`utm_source=n8n-nodes-agentsearch`).
- README: "Need more than the free tier? Get a card key" line at the top and in "Hit the 429?".
- No behavior change otherwise: same credentials, precedence (API key > wallet > free relay), prices and free allowances.

## 0.8.0 (2026-12-03)

- New optional credential **AgentSearch API Key (card-paid)**: with a prepaid `as_live_...` key every operation calls `https://api.agentsearchhq.com/v1/{tool}` with a Bearer key. Precedence API key > wallet > free relay. Free-limit errors point to https://agentsearchhq.com/pricing#card.

## 0.7.5 (2026-11-21)

- News, Search and Read, and Screenshot use the free relay when no wallet credential is set (10 free calls per IP in total each). With a wallet credential they still pay on the direct x402 API as before. The client tag is `n8n-nodes-agentsearch/0.7.5`.

## 0.7.4 (2026-11-20)
- Free search wording: the free relay now allows **25 free searches per IP in total** (a lifetime allowance since 2026-11-19, not per day), then pay per call via x402 on Base ($0.003 per search at https://api.agentsearchhq.com; wallet setup https://agentsearchhq.com/wallet-setup). The Free Search operation description, the free-limit (HTTP 429) error, the free-search template notes and the README no longer say "25 searches per day", "resets daily" or "daily limit". The Extract/Render free trial is unchanged (5 extract and 3 render calls per day per IP). No behavior change.

## 0.7.3 (2026-11-16)
- Docs only: README: News Search $0.003 per call (was still $0.005). Live direct prices: search and news $0.003, extract $0.002, render $0.005, screenshot $0.004, search_and_read $0.005; Pocket route unchanged at $0.005. No code or behavior change.

## 0.7.2 (2026-11-15)
- Direct x402 list prices now match the live API (approved 2026-11-15): search and news $0.003, extract $0.002, render $0.005, screenshot $0.004, search_and_read $0.005. Runtime price constants, tool text, docs and tests updated. Pocket route remains $0.005. The per-call ceiling stays $0.020.

## 0.7.1 (2026-11-14)
- Search, News Search and Search and Read now reject queries shorter than 2 characters before any request is sent or any payment is signed ("Query must be at least 2 characters. Nothing was sent or charged.").
- A 4xx from the free relay (other than 408/429) now surfaces as a clear "fix the input before retrying" error instead of a generic API error, so n8n Retry On Fail and AI-agent loops stop hammering a request that can't succeed.

## 0.7.0

- New **News Search** operation: `POST /x402/v1/news` on the direct x402 API, $0.008 per call (not charged when there are no results), 1-10 articles.
- New **Screenshot** operation: `POST /x402/v1/screenshot`, $0.010 per call (failed captures not charged), PNG or JPEG, optional full page and viewport. The image is returned as n8n binary data (property `data` by default); the base64 is removed from the JSON.
- New **Filters** collection on News Search and Search and Read: freshness, date_from/date_to, country, language, include_domains, exclude_domains.
- Direct prices updated to match the API: Extract $0.004 (was $0.007), Search and Read $0.009 (was $0.015). Search $0.008 and Render $0.010 unchanged.
- README: the direct per-call ceiling is $0.020 (two places still said $0.010).

## 0.6.1

Republish of 0.6.0 through the GitHub Actions **Publish to npm (with provenance)** workflow so the package carries an npm provenance statement (required for n8n verified community nodes as of 1 May 2026).

0.6.0 was tagged and that workflow ran, but `npm publish --provenance` failed with HTTP 409 (`Cannot publish over previously staged version "0.6.0"`) because 0.6.0 had already been staged or published manually. The 0.6.0 tarball on npm therefore has no provenance. This release has no functional node changes.

The publish workflow now fails early if the version in `package.json` is already on npm, so a manual publish cannot block a later provenance publish of the same version.

## 0.6.0

Search and Read operation ($0.015) on the direct x402 API; raise the per-call ceiling to $0.020.
