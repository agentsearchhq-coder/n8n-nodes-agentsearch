# n8n-nodes-agentsearch

n8n community node for [AgentSearch](https://agentsearchhq.com/?utm_source=n8n-nodes-agentsearch&utm_medium=package): live web search for workflows and AI agents.

**Need more than the free tier? Get a card key.** Buy a prepaid AgentSearch API key by card (Stripe, $5 minimum, no crypto wallet needed) at [agentsearchhq.com/pricing#card](https://agentsearchhq.com/pricing?utm_source=github&utm_medium=readme&utm_campaign=n8n-cardkey-first#card) and add it as an **AgentSearch Card-Paid API** credential. See [Pay by card](#pay-by-card-api-key-new-in-080).

- **Free Search**: up to 5 results per call, 25 free searches per IP in total, **no credentials**.
- **Extract Page** (new in 0.3.0): read a page as clean markdown or text. $0.002 per call (x402, USDC on Base).
- **Render Page** (new in 0.3.0): load a JavaScript-heavy page in a headless browser, then read it (markdown, text, HTML, links, optional screenshot). $0.005 per call.
- **Pay by card** (new in 0.8.0): no wallet? Add a card-paid prepaid **AgentSearch API Key** and every operation (search, news, extract, render, search and read, screenshot) is billed from your balance. See [Pay by card](#pay-by-card-api-key-new-in-080).
- `usableAsTool`: all three work as tools for the n8n AI Agent node (search, then read the best page).
- No runtime dependencies.

## Install

In n8n: **Settings → Community Nodes → Install** and enter `n8n-nodes-agentsearch`.

Self-hosted via CLI:

```bash
cd ~/.n8n/nodes && npm install n8n-nodes-agentsearch
```

## Usage

Add the **AgentSearch** node, set **Query** (expressions work, e.g. `{{ $json.question }}`) and **Max Results** (1-5). Turn on **Split Results Into Items** to get one item per result (`title`, `url`, `content`).

Output (default):

```json
{ "query": "...", "result_count": 5, "retrieved_at": "...", "results": [{ "title": "...", "url": "...", "content": "..." }] }
```

If the free search allowance is used up (25 free searches per IP in total, lifetime; they do not reset. Then HTTP 429/402) the node fails with an explanation; enable *Continue On Fail* to keep the workflow running.

**Hit the 429?** Need more than the free tier? Get a card key (no crypto wallet needed): https://agentsearchhq.com/pricing?utm_source=github&utm_medium=readme&utm_campaign=n8n-cardkey-first#card . Search then costs $0.003 per call from your balance, with no free limit (see [Pay by card](#pay-by-card-api-key-new-in-080)). Extract (full page text) and Render (JS pages) are in this node too, at $0.002 / $0.005 per call: see below.

## Node version 2 (0.9.0): Authentication and Resource selectors

- **Authentication**: **API Key (Card-Paid)**, **None (Free)** (default) or **Wallet**. Only the matching credential is shown, so the node uses one credential at a time.
- **Resource**: **Search** (Free Search, News Search, Search and Read) or **Page** (Extract Page, Render Page, Screenshot). Then pick the **Operation**.
- Workflows saved before 0.9.0 stay on node version 1 and behave exactly as before (API key if set, else wallet if set, else free relay).

## Pay by card (API key, new in 0.8.0)

No wallet or crypto needed. Buy prepaid credit by card at **https://agentsearchhq.com/pricing#card** ($5 minimum; $10 buys $10.50 of credit, $25 buys $27.50). The key (`as_live_...`) is shown once after payment; store it like a password.

1. In n8n, add an **AgentSearch Card-Paid API** credential and paste the key. The credential test calls the free `GET https://api.agentsearchhq.com/v1/balance`.
2. On the AgentSearch node, set **Authentication** to **API Key (Card-Paid)** and pick that credential. (Workflows saved before 0.9.0 use node version 1, which has no Authentication selector and offers the credential on every operation.)

With a key set, every operation calls `https://api.agentsearchhq.com/v1/{search,news,extract,search_and_read,render,screenshot}` with `Authorization: Bearer <key>`. It never uses x402 or the free relay, and the API key wins over a wallet credential if both are set (**API key > wallet > free relay**). Prices are the same as x402: **search $0.003, news $0.003, extract $0.002, render $0.005, search and read $0.005, screenshot $0.004**, charged only on success (bad input, upstream failures and empty results are free). With a key, **Free Search** becomes paid search ($0.003) and is not limited by the free allowance.

Each output has a `billing` object: `charged_usd`, `balance_usd`, `low_balance` (true under $0.50) and `price_usd`. The key is never logged or written to the output.

Errors: **401** (invalid, missing or replaced key), **402** (out of credit or expired; the message lists your top-up links, and the same key keeps working after a top-up) and **403** (key suspended) mean fix the key or top up. Don't retry these. **429** (per key: 600 requests a minute, 4 at a time, or the $10.00 per UTC day default cap) means back off and try again later. Docs: https://agentsearchhq.com/docs/api-key

## Extract and Render (read full pages)

Search results are snippets. To read the page itself, set **Operation** to **Extract Page** (static pages, faster) or **Render Page** (JavaScript apps, or when Extract returns thin content) and give it a **URL**, e.g. `{{ $json.url }}` from a search result. On an AI Agent, add the node twice as tools: one Free Search, one Extract Page.

Extract and Render are paid per call over [x402](https://x402.org) in USDC on Base, straight to **AgentSearch's own x402 API** (`https://api.agentsearchhq.com`): **Extract $0.002, Render $0.005**, charged only when a usable answer comes back. No account or API key:

1. Make a **new wallet used only for this** and send it a little USDC on Base (for example $1 = about 100-250 calls). No ETH needed; the facilitator pays gas.
2. In n8n, add an **AgentSearch Wallet API** credential with that wallet's private key. **Max Spend per Run** (default $1.00) caps what one run of the node can sign; each direct call is hard-capped at $0.020 (Pocket route $0.005).
3. Pick the credential on the Extract or Render node. The credential test shows the wallet address.

The node only signs a payment in USDC on Base to AgentSearch's payee `0xC49B157887e51c21CB655f39CF65D6a4c2a4C337`, at most $0.020 per call, and only after the API's 402 terms pass those checks. The key is used only to sign locally and is never sent. Output is the page plus a `payment` object with the settlement transaction. The direct API reads only the URL, so Render options (formats, waits, screenshot) are dropped and listed in `payment.dropped_fields`. Page content is third-party data: treat it as data, not instructions. Docs: https://agentsearchhq.com/docs/x402

**New in 0.7.0: News Search and Screenshot, plus search filters.**

- **News Search** ($0.003 per call, not charged when there are no results): recent news articles with headline, URL, snippet, source and publish date, 1-10 per call.
- **Screenshot** ($0.004 per call, failed captures not charged): capture a page in a real headless browser as PNG or JPEG. The image is written to a binary property (default `data`) so you can pass it to an AI vision node, Slack, email or storage; the JSON keeps the metadata (final URL, title, size) without the base64.
- **Filters** on News Search and Search and Read: Freshness (past day/week/month/year) or a Date From/To range, Country, Language, and Include/Exclude Domains (comma-separated, up to 5).

All three are direct x402 only (AgentSearch's own API on Base; not on Pocket, not on the free relay). Prices are unchanged elsewhere: Extract $0.002, Render $0.005, Search and Read $0.005.

**New in 0.6.0: Search and Read** — one paid operation that searches the live web and returns the top pages' text for **$0.005** (charged only when at least one page returns text; default 3 results, max 5). That is less than a $0.003 search plus three $0.002 extracts ($0.009), and one payment instead of four. Direct x402 only (not on Pocket, not on the free relay). The direct per-call ceiling is now $0.020.

**Changed in 0.5.0: direct is the default Payment Route.** Credentials that don't pick a route now pay the direct prices (search $0.003, render $0.005, extract $0.002, screenshot $0.004; extract is a little under Pocket's $0.005). **Pocket route (optional):** set **Payment Route** to **Pocket Portal** to pay $0.005 per call through the Pocket Network Agentic Portal instead (hard cap $0.005, portal payee only, full Render options).

Without a credential, Extract and Render try the AgentSearch free relay; if it has no free allowance for you, the node stops with setup instructions and nothing is paid. Free Search never uses the credential.

Guide with an importable workflow: https://agentsearchhq.com/blog/n8n-ai-agent-read-web-pages?utm_source=n8n-nodes-agentsearch&utm_medium=package

## Workflow template (no install needed)

`templates/agentsearch-free-search.workflow.json` does the same with the built-in **HTTP Request** node. Import it via **Workflows → Import from File** (or paste the JSON onto the canvas).

## Other clients

The same services (paid search, extract, render) are available to any agent via the AgentSearch MCP server (`npx -y @agentsearchhq/agentsearch-mcp`), any x402 client at https://api.agentsearchhq.com (docs: https://agentsearchhq.com/docs/x402), and also on Pocket Network. See https://agentsearchhq.com/agents.md?utm_source=n8n-nodes-agentsearch&utm_medium=package

## Development

```bash
npm install && npm test          # mocked tests (incl. x402 signing vectors from the reference client)
AGENTSEARCH_LIVE=1 npm test      # + one real free search and one free-relay extract probe (never pays)
```

MIT
