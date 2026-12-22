// 0.8.0: card-paid prepaid API key (as_live_...). All HTTP is mocked; nothing is paid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { AgentSearch, LIMIT_MESSAGE, LIFE_LIMIT_MESSAGES, KEY_HINT, trialLimitMessage, paidOnlyMessage, keyErrorText } = require("../dist/nodes/AgentSearch/AgentSearch.node.js");
const { AgentSearchApiKeyApi } = require("../dist/credentials/AgentSearchApiKeyApi.credentials.js");
const { vectors } = JSON.parse(readFileSync(new URL("./x402-vectors.json", import.meta.url)));

const KEY = "as_live_TESTKEY0123456789abcdef";
const versioned = new AgentSearch();
const node = versioned.nodeVersions[1]; // existing tests cover workflows saved with node version 1 (0.2.x-0.8.1)
// creds: { agentSearchApiKeyApi?: {...}, agentSearchWalletApi?: {...} }
function ctx(params, httpRequest, creds = {}) {
  return {
    getInputData: () => [{ json: {} }],
    getNodeParameter: (n, _i, d) => (n in params ? params[n] : d),
    getNode: () => ({ name: "AgentSearch", type: "agentSearch" }),
    getCredentials: async (name) => { if (!creds[name]) throw new Error("Node does not have any credentials set"); return creds[name]; },
    continueOnFail: () => false,
    helpers: { httpRequest },
  };
}
const ok = (body, headers = {}) => ({ statusCode: 200, headers: { "x-agentsearch-balance-usd": "4.997", "x-agentsearch-charged-usd": "0.003", ...headers }, body });
const keyOnly = { agentSearchApiKeyApi: { apiKey: KEY } };
const both = { agentSearchApiKeyApi: { apiKey: KEY }, agentSearchWalletApi: { privateKey: vectors[0].key, maxSpendPerRunUsd: 1 } };
const noKeyLeak = (calls, items) => {
  for (const r of calls) {
    const h = { ...r.headers }; delete h.Authorization;
    assert.ok(!JSON.stringify({ ...r, headers: h }).includes(KEY), "key only in the Authorization header");
  }
  if (items) assert.ok(!JSON.stringify(items).includes(KEY), "key never in output");
};

test("credential: one password field, Bearer auth, free GET /v1/balance test", () => {
  const c = new AgentSearchApiKeyApi();
  assert.equal(c.name, "agentSearchApiKeyApi");
  assert.equal(c.displayName, "AgentSearch Card-Paid API");
  assert.equal(c.properties.length, 1);
  assert.equal(c.properties[0].name, "apiKey");
  assert.equal(c.properties[0].typeOptions.password, true);
  assert.equal(c.authenticate.properties.headers.Authorization, "=Bearer {{$credentials.apiKey}}");
  assert.equal(c.test.request.method, "GET");
  assert.equal(`${c.test.request.baseURL}${c.test.request.url}`, "https://api.agentsearchhq.com/v1/balance");
});

const ROUTES = [
  ["freeSearch", { query: "x402 protocol", maxResults: 3 }, "search", { query: "x402 protocol", max_results: 3 }],
  ["extract", { url: "https://example.com", maxChars: 8000 }, "extract", { url: "https://example.com", max_chars: 8000 }],
  ["render", { url: "https://example.com" }, "render", { url: "https://example.com" }],
  ["news", { query: "n8n", newsMaxResults: 4, filters: { freshness: "day" } }, "news", { query: "n8n", max_results: 4, freshness: "day" }],
  ["searchAndRead", { query: "n8n", numResults: 2 }, "search_and_read", { query: "n8n", num_results: 2, max_chars: 8000 }],
  ["screenshot", { url: "https://example.com", screenshotFormat: "png" }, "screenshot", { url: "https://example.com", format: "png" }],
];
for (const [operation, params, path, body] of ROUTES) {
  test(`API key: ${operation} -> one POST /v1/${path} with Bearer, no x402, no relay`, async () => {
    const calls = [];
    const [items] = await node.execute.call(ctx({ operation, ...params }, async (r) => { calls.push(r); return ok({ provider: "p", results: [] }); }, both));
    assert.equal(calls.length, 1);
    const r = calls[0];
    assert.equal(r.method, "POST");
    assert.equal(r.url, `https://api.agentsearchhq.com/v1/${path}`);
    assert.equal(r.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(r.headers["PAYMENT-SIGNATURE"], undefined);
    assert.equal(r.headers["X-Agent-Client"], "n8n-nodes-agentsearch/0.9.0");
    assert.deepEqual(r.body, body);
    assert.equal(items.length, 1);
    assert.equal(items[0].json.provider, undefined);
    assert.equal(items[0].json.billing.route, "agentsearch-api-key");
    assert.equal(items[0].json.billing.balance_usd, "4.997");
    assert.equal(items[0].json.payment, undefined);
    noKeyLeak(calls, items);
  });
}

test("API key: search parses results like the relay, split works", async () => {
  const c = ctx({ query: "qq", split: true }, async () => ok({ query: "qq", results: [{ title: "a", url: "https://a" }, { title: "b", url: "https://b" }] }), keyOnly);
  const [items] = await node.execute.call(c);
  assert.deepEqual(items.map((i) => i.json), [{ query: "qq", title: "a", url: "https://a" }, { query: "qq", title: "b", url: "https://b" }]);
});

test("API key: extract reports dropped formats, caps max_chars at 50000, low balance flag", async () => {
  const calls = [];
  const [items] = await node.execute.call(ctx({ operation: "extract", url: "https://example.com", maxChars: 100000, extractFormats: ["text"] }, async (r) => { calls.push(r); return ok({ markdown: "# hi" }, { "x-agentsearch-low-balance": "true" }); }, keyOnly));
  assert.equal(calls[0].body.max_chars, 50000);
  assert.equal(items[0].json.markdown, "# hi");
  assert.deepEqual(items[0].json.billing.dropped_fields, ["formats"]);
  assert.equal(items[0].json.billing.low_balance, true);
});

test("API key: screenshot base64 becomes binary data", async () => {
  const png = Buffer.from("fakepng").toString("base64");
  const [items] = await node.execute.call(ctx({ operation: "screenshot", url: "https://example.com" }, async () => ok({ url: "https://example.com", screenshot: { format: "png", base64: png, width: 1280 } }), keyOnly));
  assert.equal(items[0].binary.data.mimeType, "image/png");
  assert.equal(items[0].json.screenshot.base64, undefined);
  assert.equal(items[0].json.screenshot.width, 1280);
});

const live401 = { error: "invalid_api_key", message: "This API key is not valid. Get a key with a card: https://agentsearchhq.com/pricing#card", get_key_url: "https://agentsearchhq.com/pricing#card" };
test("API key: 401 (live shape) -> fix the key, no retry, key not echoed", async () => {
  const calls = [];
  await assert.rejects(
    node.execute.call(ctx({ query: "qq" }, async (r) => { calls.push(r); return { statusCode: 401, headers: {}, body: live401 }; }, keyOnly)),
    (e) => /HTTP 401 invalid_api_key/.test(e.message) && /Do not retry/.test(e.message) && /pricing#card/.test(e.message) && !e.message.includes(KEY),
  );
  assert.equal(calls.length, 1, "never retried");
});

test("API key: 402 -> top-up links, no retry", async () => {
  const calls = [];
  const body = { error: "insufficient_credit", message: "Balance too low", top_up: [{ amount_usd: 10, buy_url: "https://buy.stripe.com/x" }] };
  await assert.rejects(
    node.execute.call(ctx({ operation: "news", query: "qq" }, async (r) => { calls.push(r); return { statusCode: 402, headers: {}, body }; }, keyOnly)),
    (e) => /HTTP 402 insufficient_credit/.test(e.message) && e.message.includes("https://buy.stripe.com/x") && /Do not retry/.test(e.message),
  );
  assert.equal(calls.length, 1);
});

test("API key: 403 suspended and 429 back off", async () => {
  await assert.rejects(node.execute.call(ctx({ query: "qq" }, async () => ({ statusCode: 403, headers: {}, body: { error: "key_suspended", message: "x" } }), keyOnly)), (e) => /HTTP 403 key_suspended/.test(e.message) && /AgentSearchhq@gmail.com/.test(e.message));
  const calls = [];
  await assert.rejects(node.execute.call(ctx({ query: "qq" }, async (r) => { calls.push(r); return { statusCode: 429, headers: {}, body: { error: "rate_limited", message: "slow down" } }; }, keyOnly)), (e) => /HTTP 429 rate_limited/.test(e.message) && /Back off/.test(e.message));
  assert.equal(calls.length, 1);
});

test("API key: malformed key is refused before anything is sent", async () => {
  const calls = [];
  await assert.rejects(
    node.execute.call(ctx({ query: "qq" }, async (r) => { calls.push(r); return ok({}); }, { agentSearchApiKeyApi: { apiKey: "sk-not an agentsearch key\r\nX: y" } })),
    (e) => /as_live_/.test(e.message) && !e.message.includes("sk-not"),
  );
  assert.equal(calls.length, 0);
});

test("API key: network failure message never contains the key", async () => {
  await assert.rejects(
    node.execute.call(ctx({ query: "qq" }, async () => { throw new Error(`socket hang up Bearer ${KEY}`); }, keyOnly)),
    (e) => !e.message.includes(KEY) && /charged only on success/.test(e.message),
  );
});

test("empty API key field falls back to the free relay (unchanged behaviour)", async () => {
  const calls = [];
  await node.execute.call(ctx({ query: "qq" }, async (r) => { calls.push(r); return { results: [] }; }, { agentSearchApiKeyApi: { apiKey: "  " } }));
  assert.equal(calls[0].url, "https://relay.agentsearchhq.com/v1/search");
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("keyErrorText handles string and object error shapes", () => {
  assert.deepEqual(keyErrorText(live401).code, "invalid_api_key");
  assert.deepEqual(keyErrorText({ error: { code: "busy", message: "m" } }), { code: "busy", message: "m", topUp: [] });
});

test("free-tier exhaustion messages point wallet-less users to a card key", async () => {
  assert.equal(KEY_HINT, "Keep going with no crypto wallet needed: buy a card-paid API key ($5 minimum, Stripe): https://agentsearchhq.com/pricing?utm_source=n8n-nodes-agentsearch&utm_medium=limit-message&utm_campaign=cardkey-first#card");
  for (const m of [LIMIT_MESSAGE, ...Object.values(LIFE_LIMIT_MESSAGES), trialLimitMessage("extract"), paidOnlyMessage("render")]) {
    assert.ok(m.includes(KEY_HINT), m);
  }
  // relay 402 on free search is also the limit message
  await assert.rejects(node.execute.call(ctx({ query: "qq" }, async () => { throw Object.assign(new Error("x"), { httpCode: "402" }); })), (e) => e.message === LIMIT_MESSAGE);
});

test("0.8.1: card key is the first option in every limit message, wallet second", () => {
  for (const m of [LIMIT_MESSAGE, ...Object.values(LIFE_LIMIT_MESSAGES), trialLimitMessage("extract"), paidOnlyMessage("render")]) {
    const card = m.indexOf("no crypto wallet needed");
    const wallet = m.search(/Or, (if you already have a crypto wallet|with a crypto wallet)/);
    assert.ok(card >= 0 && wallet > card, m.slice(0, 120));
    assert.ok(m.indexOf("utm_campaign=cardkey-first#card") > 0);
  }
});
