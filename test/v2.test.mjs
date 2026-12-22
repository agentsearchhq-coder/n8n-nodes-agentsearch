// 0.9.0: node version 2 (Authentication selector + Resource/Operation) and backward compatibility with version 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { AgentSearch } = require("../dist/nodes/AgentSearch/AgentSearch.node.js");
const { NodeHelpers } = require("n8n-workflow");
const { vectors } = JSON.parse(readFileSync(new URL("./x402-vectors.json", import.meta.url)));

const KEY = "as_live_TESTKEY0123456789abcdef";
const versioned = new AgentSearch();
const v1 = versioned.nodeVersions[1];
const v2 = versioned.nodeVersions[2];

// creds: { agentSearchApiKeyApi?: {...}, agentSearchWalletApi?: {...} }; records which credential types were read.
function ctx(params, httpRequest, creds = {}) {
  const reads = [];
  const c = {
    reads,
    getInputData: () => [{ json: {} }],
    getNodeParameter: (n, _i, d) => (n in params ? params[n] : d),
    getNode: () => ({ name: "AgentSearch", type: "agentSearch" }),
    getCredentials: async (name) => { reads.push(name); if (!creds[name]) throw new Error("Node does not have any credentials set"); return creds[name]; },
    continueOnFail: () => false,
    helpers: { httpRequest },
  };
  return c;
}
const keyCred = { agentSearchApiKeyApi: { apiKey: KEY } };
const walletCred = { agentSearchWalletApi: { privateKey: vectors[0].key, maxSpendPerRunUsd: 1 } };
const both = { ...keyCred, ...walletCred };

test("0.9.0 versioned node: versions 1 and 2, default version 2, class name AgentSearch", () => {
  assert.ok(versioned.nodeVersions, "versioned");
  assert.deepEqual(Object.keys(versioned.nodeVersions).map(Number).sort(), [1, 2]);
  assert.equal(versioned.currentVersion, 2);
  assert.equal(versioned.description.name, "agentSearch");
  assert.equal(v1.description.version, 1);
  assert.equal(v2.description.version, 2);
  assert.equal(typeof v1.execute, "function");
  assert.equal(typeof v2.execute, "function");
  assert.equal(typeof v2.methods.credentialTest.agentSearchWalletTest, "function");
});

test("0.9.0 v2: Authentication selector, one credential at a time with mutually exclusive displayOptions", () => {
  const d = v2.description;
  const auth = d.properties.find((p) => p.name === "authentication");
  assert.equal(auth.type, "options");
  assert.deepEqual(auth.options.map((o) => o.value).sort(), ["apiKey", "none", "wallet"]);
  assert.deepEqual(auth.options.map((o) => o.name), [...auth.options.map((o) => o.name)].sort((a, b) => a.localeCompare(b)));
  const key = d.credentials.find((c) => c.name === "agentSearchApiKeyApi");
  const wallet = d.credentials.find((c) => c.name === "agentSearchWalletApi");
  assert.deepEqual(key.displayOptions.show.authentication, ["apiKey"]);
  assert.deepEqual(wallet.displayOptions.show.authentication, ["wallet"]);
  for (const authentication of ["apiKey", "wallet", "none"]) {
    const visible = d.credentials.filter((c) => NodeHelpers.displayParameter({ authentication }, c, { typeVersion: 2 }, d));
    assert.ok(visible.length <= 1, "at most one credential visible for " + authentication);
  }
});

test("0.9.0 v2: Resource selector groups the 6 operations; each list alphabetized; values unchanged", () => {
  const d = v2.description;
  const res = d.properties.find((p) => p.name === "resource");
  assert.deepEqual(res.options.map((o) => o.value), ["page", "search"]);
  const ops = d.properties.filter((p) => p.name === "operation");
  assert.equal(ops.length, 2);
  const byRes = Object.fromEntries(ops.map((p) => [p.displayOptions.show.resource[0], p]));
  assert.deepEqual(byRes.search.options.map((o) => o.name), ["Free", "News", "Search and Read"]);
  assert.deepEqual(byRes.page.options.map((o) => o.name), ["Extract", "Render", "Screenshot"]);
  const values = ops.flatMap((p) => p.options.map((o) => o.value)).sort();
  assert.deepEqual(values, ["extract", "freeSearch", "news", "render", "screenshot", "searchAndRead"]);
  for (const p of ops) for (const o of p.options) assert.ok(o.action);
  for (const p of d.properties.filter((p) => !["resource", "operation", "authentication"].includes(p.name))) {
    assert.equal(p.displayOptions?.show?.resource, undefined, p.name + " is shown by operation, not resource");
  }
});

test("0.9.0 v2: Authentication 'API Key' uses the key; 'Wallet' ignores an attached key; 'None' ignores both", async () => {
  let calls = [];
  const http = async (r) => { calls.push(r); return r.url.includes("api.agentsearchhq.com") ? { statusCode: 200, headers: {}, body: { results: [] } } : { results: [] }; };

  calls = [];
  let c = ctx({ authentication: "apiKey", resource: "search", operation: "freeSearch", query: "qq" }, http, both);
  await v2.execute.call(c);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.agentsearchhq.com/v1/search");
  assert.equal(calls[0].headers.Authorization, "Bearer " + KEY);

  calls = [];
  c = ctx({ authentication: "wallet", resource: "search", operation: "freeSearch", query: "qq" }, http, both);
  await v2.execute.call(c);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://relay.agentsearchhq.com/v1/search", "wallet auth: Free Search stays on the free relay");
  assert.ok(!c.reads.includes("agentSearchApiKeyApi"), "wallet auth never reads the API key");

  calls = [];
  c = ctx({ authentication: "none", resource: "search", operation: "news", query: "qq" }, async (r) => { calls.push(r); return { results: [] }; }, both);
  await v2.execute.call(c);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://relay.agentsearchhq.com/"), "none: free relay");
  assert.ok(!c.reads.includes("agentSearchApiKeyApi") && !c.reads.includes("agentSearchWalletApi"), "none reads no credential");

  calls = [];
  c = ctx({ authentication: "none", resource: "page", operation: "extract", url: "https://example.com" }, async (r) => { calls.push(r); return { statusCode: 200, headers: {}, body: { markdown: "x" } }; }, both);
  await v2.execute.call(c);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://relay.agentsearchhq.com/"), "none: extract uses free relay, never signs");
  assert.ok(!c.reads.includes("agentSearchWalletApi"));
});

test("0.9.0 v2: Authentication 'API Key' without a key stops with a clear error, nothing sent", async () => {
  let calls = 0;
  await assert.rejects(
    v2.execute.call(ctx({ authentication: "apiKey", resource: "search", operation: "freeSearch", query: "qq" }, async () => { calls++; return {}; }, {})),
    /Authentication is set to "API Key"/,
  );
  assert.equal(calls, 0);
});

test("0.9.0 v2: page operations still reach the wallet/free path exactly like version 1", async () => {
  const calls = [];
  const c = ctx({ authentication: "wallet", resource: "page", operation: "extract", url: "https://example.com" }, async (r) => { calls.push(r); return { statusCode: 200, headers: {}, body: { markdown: "x" } }; }, {});
  await v2.execute.call(c);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://relay.agentsearchhq.com/v1/extract"));
});

test("0.9.0 v1 workflows: no Authentication parameter keeps API key > wallet > free relay", async () => {
  let calls = [];
  const http = async (r) => { calls.push(r); return { statusCode: 200, headers: {}, body: { results: [] } }; };
  await v1.execute.call(ctx({ operation: "news", query: "qq" }, http, both));
  assert.equal(calls[0].url, "https://api.agentsearchhq.com/v1/news", "v1 with key: key wins");
  calls = [];
  await v1.execute.call(ctx({ query: "qq" }, async (r) => { calls.push(r); return { results: [] }; }, {}));
  assert.equal(calls[0].url, "https://relay.agentsearchhq.com/v1/search");
});
