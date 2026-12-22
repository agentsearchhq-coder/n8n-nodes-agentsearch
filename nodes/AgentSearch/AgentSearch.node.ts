import type {
	IBinaryKeyData,
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	ICredentialsDecrypted,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeCredentialTestResult,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, VersionedNodeType } from 'n8n-workflow';
import {
	addressOf,
	atomicToUsd,
	BASE_NETWORK,
	createPaymentPayload,
	decodeBase64Json,
	encodePaymentHeader,
	MAX_PER_CALL_ATOMIC,
	parsePrivateKey,
	PORTAL_PAYEE,
	DIRECT_MAX_PER_CALL_ATOMIC,
	DIRECT_PAYEE,
	DIRECT_URL,
	selectAccept,
	USDC_BASE,
	type PaymentRequired,
} from './x402';

export const FREE_RELAY_URL = 'https://relay.agentsearchhq.com/v1/search';
export const RELAY_BASE_URL = 'https://relay.agentsearchhq.com';
export const PORTAL_URL = 'https://agent.pocket.network';
export const CLIENT_TAG = 'n8n-nodes-agentsearch/0.9.0';
const DOCS = 'https://agentsearchhq.com/?utm_source=n8n-nodes-agentsearch&utm_medium=package';
const GUIDE = 'https://agentsearchhq.com/blog/n8n-ai-agent-read-web-pages?utm_source=n8n-nodes-agentsearch&utm_medium=package';
export const API_BASE_URL = 'https://api.agentsearchhq.com';
export const BUY_KEY_URL = 'https://agentsearchhq.com/pricing#card';
// 0.8.1: the card key is the first option shown when the free tier runs out; the link carries a conversion marker.
export const BUY_KEY_URL_CAP = 'https://agentsearchhq.com/pricing?utm_source=n8n-nodes-agentsearch&utm_medium=limit-message&utm_campaign=cardkey-first#card';
export const KEY_HINT = `Keep going with no crypto wallet needed: buy a card-paid API key ($5 minimum, Stripe): ${BUY_KEY_URL_CAP}`;
export const LIMIT_MESSAGE =
	`Free AgentSearch limit reached (25 free searches per IP in total, then pay per call; they do not reset). ${KEY_HINT} (then add it as an "AgentSearch Card-Paid API" credential: search, extract, render and the other operations then bill from its balance, with no free limit). Or, if you already have a crypto wallet, use the paid API for unlimited search plus extract (static pages) and render (JavaScript-heavy pages, or when extract returns thin content): AgentSearch's own x402 API on Base, Extract $0.002, Render $0.005 per call in USDC; Pocket route $0.005 optional. Docs: ${DOCS}`;


export const LIFE_LIMIT_MESSAGES: Record<string, string> = {
	news: `Free AgentSearch news limit reached (10 free news searches per IP in total, then pay per call; they do not reset). ${KEY_HINT} (add it as an "AgentSearch Card-Paid API" credential). Or, with a crypto wallet, add an AgentSearch Wallet API credential to this node to pay $0.003 per call in USDC on Base via x402. Docs: ${DOCS}`,
	searchAndRead: `Free AgentSearch search-and-read limit reached (10 free search-and-read calls per IP in total, then pay per call; they do not reset). ${KEY_HINT} (add it as an "AgentSearch Card-Paid API" credential). Or, with a crypto wallet, add an AgentSearch Wallet API credential to this node to pay $0.005 per call in USDC on Base via x402. Docs: ${DOCS}`,
	screenshot: `Free AgentSearch screenshot limit reached (10 free screenshots per IP in total, then pay per call; they do not reset). ${KEY_HINT} (add it as an "AgentSearch Card-Paid API" credential). Or, with a crypto wallet, add an AgentSearch Wallet API credential to this node to pay $0.004 per call in USDC on Base via x402. Docs: ${DOCS}`,
};

export const MIN_QUERY_CHARS = 2;
export const QUERY_TOO_SHORT_MESSAGE = 'Query must be at least 2 characters. Nothing was sent or charged.';

type PageOperation = 'extract' | 'render';
export const PORTAL_SERVICES: Record<PageOperation, { serviceId: string; path: string }> = {
	extract: { serviceId: 'agentsearch-web-extract-v1', path: '/v1/extract' },
	render: { serviceId: 'agentsearch-web-render-v1', path: '/v1/render' },
};

export const WALLET_SETUP =
	'Add an "AgentSearch Wallet API" credential to this node: the private key of a NEW wallet made only for this, funded with a little USDC on Base (for example $1 = about 100-250 calls; no ETH needed). Each call is paid over x402 to AgentSearch\'s own API on Base (Extract $0.002, Render $0.005; failed calls are not charged), or $0.005 through the Pocket Network Agentic Portal if you pick that Payment Route. Free Search stays free and needs no credential. Guide: ' +
	GUIDE;

export function paidOnlyMessage(op: PageOperation): string {
	return `${op === 'extract' ? 'Extract' : 'Render'} is a paid operation (${op === 'extract' ? '$0.002' : '$0.005'} per call in USDC on Base via x402) and no wallet credential is set, so nothing was paid. ${KEY_HINT} (add it as an "AgentSearch Card-Paid API" credential). Or, with a crypto wallet: ${WALLET_SETUP}`;
}
export function trialLimitMessage(op: PageOperation): string {
	return `Free ${op} allowance for today is used up. ${KEY_HINT} (add it as an "AgentSearch Card-Paid API" credential). Or, with a crypto wallet, continue at ${op === 'extract' ? '$0.002' : '$0.005'} per call (x402, USDC on Base): ${WALLET_SETUP}`;
}

const headerOf = (headers: unknown, name: string): string | undefined => {
	const h = (headers ?? {}) as Record<string, unknown>;
	const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
	const v = key ? h[key] : undefined;
	return Array.isArray(v) ? String(v[0]) : v === undefined || v === null ? undefined : String(v);
};

interface FullResponse {
	statusCode: number;
	headers: Record<string, unknown>;
	body: unknown;
}

function errorText(body: unknown): string {
	const e = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
	if (e && typeof e === 'object') return `${String(e.code ?? '')} ${String(e.message ?? '')}`.trim();
	if (typeof body === 'string') return body.slice(0, 300);
	try {
		return JSON.stringify(body).slice(0, 300);
	} catch {
		return '';
	}
}

// Node version 1 (0.2.x-0.8.1): flat Operation list, both credentials offered, runtime precedence
// API key > wallet > free relay. Kept unchanged in behavior so workflows saved with typeVersion 1 keep working.
// New nodes are created as version 2 (see AgentSearch below).
class AgentSearchV1 {
	description: INodeTypeDescription = {
		displayName: 'AgentSearch',
		name: 'agentSearch',
		icon: { light: 'file:agentsearch.svg', dark: 'file:agentsearch.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Free live web search for AI agents, plus News Search ($0.003), page Extract ($0.002), JavaScript Render ($0.005), Screenshot ($0.004), and Search + Read ($0.005) per call via a card-paid API key or x402',
		defaults: { name: 'AgentSearch' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				// 0.8.0: card-paid prepaid key. Precedence: API key > wallet > free relay.
				name: 'agentSearchApiKeyApi',
				required: false,
			},
			{
				name: 'agentSearchWalletApi',
				required: false,
				testedBy: 'agentSearchWalletTest',
				displayOptions: { show: { operation: ['extract', 'render', 'searchAndRead', 'news', 'screenshot'] } },
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Extract Page',
						value: 'extract',
						action: 'Extract a page as markdown',
						description: 'Read a page as clean markdown or text ($0.002 per call, API key or wallet credential)',
					},
					{ name: 'Free Search', value: 'freeSearch', action: 'Search the web for free', description: 'Up to 5 results, 25 free searches per IP in total, no key ($0.003 per call from your balance with a card-paid API key)' },
					{
						name: 'News Search',
						value: 'news',
						action: 'Search recent news',
						description: 'Recent news articles with date, source and snippet ($0.003 per call, not charged when no results; API key or wallet credential)',
					},
					{
						name: 'Render Page',
						value: 'render',
						action: 'Render a dynamic page',
						description: 'Load a JavaScript-heavy page in a headless browser and read it ($0.005 per call, API key or wallet credential)',
					},
					{
						name: 'Screenshot',
						value: 'screenshot',
						action: 'Take a screenshot of a page',
						description: 'Capture a page in a real headless browser as a PNG or JPEG binary ($0.004 per call, failed captures not charged; API key or wallet credential)',
					},
					{
						name: 'Search and Read',
						value: 'searchAndRead',
						action: 'Search and read top pages',
						description: 'Search the live web and return the top pages\' text in one paid call ($0.005, charged only when at least one page returns text; API key or wallet credential)',
					},
				],
				default: 'freeSearch',
			},
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'latest n8n release',
				displayOptions: { show: { operation: ['freeSearch', 'searchAndRead', 'news'] } },
			},
			{
				displayName: 'Max Results',
				name: 'maxResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 5 },
				default: 5,
				displayOptions: { show: { operation: ['freeSearch'] } },
			},
			{
				displayName: 'Max Results',
				name: 'newsMaxResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 10 },
				default: 5,
				description: 'How many news articles to return (default 5, max 10)',
				displayOptions: { show: { operation: ['news'] } },
			},
			{
				displayName: 'Number of Results to Read',
				name: 'numResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 5 },
				default: 3,
				description: 'How many top search results to read (default 3, max 5)',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Split Results Into Items',
				name: 'split',
				type: 'boolean',
				default: false,
				description: 'Whether to output one item per result instead of one item with a results array',
				displayOptions: { show: { operation: ['freeSearch'] } },
			},
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'https://example.com/article',
				description: 'Absolute public http(s) URL of the page to read',
				displayOptions: { show: { operation: ['extract', 'render', 'screenshot'] } },
			},
			{
				displayName: 'Formats',
				name: 'extractFormats',
				type: 'multiOptions',
				options: [
					{ name: 'Markdown', value: 'markdown' },
					{ name: 'Text', value: 'text' },
				],
				default: ['markdown'],
				description: 'Renderings to return',
				displayOptions: { show: { operation: ['extract'] } },
			},
			{
				displayName: 'Formats',
				name: 'renderFormats',
				type: 'multiOptions',
				options: [
					{ name: 'HTML', value: 'html' },
					{ name: 'Links', value: 'links' },
					{ name: 'Markdown', value: 'markdown' },
					{ name: 'Text', value: 'text' },
				],
				default: ['markdown'],
				description: 'Renderings of the rendered page to return',
				displayOptions: { show: { operation: ['render'] } },
			},
			{
				displayName: 'Max Characters',
				name: 'maxChars',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100000 },
				default: 20000,
				description: 'Cap on returned characters per format',
				displayOptions: { show: { operation: ['extract', 'render'] } },
			},
			{
				displayName: 'Max Characters Per Page',
				name: 'searchAndReadMaxChars',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 20000 },
				default: 8000,
				description: 'Cap on returned characters of page text per result (default 8000, max 20000)',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Render Fallback',
				name: 'renderFallback',
				type: 'boolean',
				default: false,
				description: 'Whether to render at most one thin page in the same $0.005 call if extract returns little text',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				description: 'Optional search filters (direct x402 API)',
				displayOptions: { show: { operation: ['news', 'searchAndRead'] } },
				options: [
					{ displayName: 'Country', name: 'country', type: 'string', default: '', placeholder: 'us', description: '2-letter ISO 3166-1 country code, e.g. us, gb, de' },
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', placeholder: '2026-11-01', description: 'Only results on or after this date (YYYY-MM-DD). Do not combine with Freshness.' },
					{ displayName: 'Date To', name: 'date_to', type: 'string', default: '', placeholder: '2026-11-12', description: 'Only results on or before this date (YYYY-MM-DD)' },
					{ displayName: 'Exclude Domains', name: 'exclude_domains', type: 'string', default: '', placeholder: 'pinterest.com, quora.com', description: 'Comma-separated domains to never return (up to 5)' },
					{
						displayName: 'Freshness',
						name: 'freshness',
						type: 'options',
						options: [
							{ name: 'Past Day', value: 'day' },
							{ name: 'Past Week', value: 'week' },
							{ name: 'Past Month', value: 'month' },
							{ name: 'Past Year', value: 'year' },
						],
						default: 'week',
						description: 'Only results from this recent period',
					},
					{ displayName: 'Include Domains', name: 'include_domains', type: 'string', default: '', placeholder: 'reuters.com, apnews.com', description: 'Comma-separated domains to search only (up to 5, subdomains included)' },
					{ displayName: 'Language', name: 'language', type: 'string', default: '', placeholder: 'en', description: 'ISO 639-1 language, e.g. en, es or pt-BR' },
				],
			},
			{
				displayName: 'Image Format',
				name: 'screenshotFormat',
				type: 'options',
				options: [
					{ name: 'PNG', value: 'png' },
					{ name: 'JPEG', value: 'jpeg' },
				],
				default: 'png',
				displayOptions: { show: { operation: ['screenshot'] } },
			},
			{
				displayName: 'Options',
				name: 'screenshotOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['screenshot'] } },
				options: [
					{ displayName: 'Binary Property', name: 'binaryProperty', type: 'string', default: 'data', description: 'Name of the binary property to write the image to' },
					{ displayName: 'Full Page', name: 'fullPage', type: 'boolean', default: false, description: 'Whether to capture the whole page (clipped at 4000 px tall) instead of the viewport' },
					{ displayName: 'Viewport Height', name: 'height', type: 'number', typeOptions: { minValue: 240, maxValue: 1600 }, default: 800, description: 'Viewport height in CSS pixels (240-1600)' },
					{ displayName: 'Viewport Width', name: 'width', type: 'number', typeOptions: { minValue: 320, maxValue: 1920 }, default: 1280, description: 'Viewport width in CSS pixels (320-1920; e.g. 390 for mobile)' },
				],
			},
			{
				displayName: 'Options',
				name: 'renderOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['render'] } },
				options: [
					{
						displayName: 'Block Resources',
						name: 'block',
						type: 'multiOptions',
						options: [
							{ name: 'Font', value: 'font' },
							{ name: 'Image', value: 'image' },
							{ name: 'Media', value: 'media' },
							{ name: 'Stylesheet', value: 'stylesheet' },
						],
						default: ['media', 'font'],
						description: 'Resource types to block while rendering',
					},
					{
						displayName: 'Full Page Screenshot',
						name: 'fullPage',
						type: 'boolean',
						default: false,
						description: 'Whether to capture the full page height (clipped to 4000 px) when taking a screenshot',
					},
					{
						displayName: 'Screenshot',
						name: 'screenshot',
						type: 'boolean',
						default: false,
						description: 'Whether to also capture a screenshot, returned as base64',
					},
					{
						displayName: 'Wait For Selector',
						name: 'waitForSelector',
						type: 'string',
						default: '',
						description: 'CSS selector to wait for (at most 1.5 s) before reading the page',
					},
					{
						displayName: 'Wait Milliseconds',
						name: 'waitMs',
						type: 'number',
						typeOptions: { minValue: 0, maxValue: 1500 },
						default: 0,
						description: 'Extra fixed wait after load (0-1500 ms)',
					},
					{
						displayName: 'Wait Until',
						name: 'waitUntil',
						type: 'options',
						options: [
							{ name: 'DOM Content Loaded', value: 'domcontentloaded' },
							{ name: 'Load', value: 'load' },
							{ name: 'Network Idle', value: 'networkidle' },
						],
						default: 'domcontentloaded',
						description: 'Navigation event to wait for before reading the page',
					},
				],
			},
		],
	};

	methods = {
		credentialTest: {
			async agentSearchWalletTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted,
			): Promise<INodeCredentialTestResult> {
				const data = (credential.data ?? {}) as ICredentialDataDecryptedObject;
				let address: string;
				try {
					address = addressOf(parsePrivateKey(String(data.privateKey ?? '')));
				} catch (e) {
					return { status: 'Error', message: (e as Error).message };
				}
				const cap = Number(data.maxSpendPerRunUsd ?? 1);
				if (!Number.isFinite(cap) || cap <= 0) return { status: 'Error', message: 'Max Spend per Run must be a positive number of USD.' };
				return {
					status: 'OK',
					message: `Valid key for wallet ${address}. Fund it with USDC on Base (no ETH needed); each Extract ($0.002) or Render ($0.005) call pays AgentSearch's x402 API ($0.005 on the Pocket route).`,
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		let signedAtomic = 0n;
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i, 'freeSearch') as string;
				// 0.9.0 (node version 2): the Authentication selector picks exactly one credential.
				// Version 1 workflows have no Authentication parameter: keep API key > wallet > free relay.
				const auth = authMode.call(this, i);
				// 0.8.0: a card-paid API key takes precedence over the wallet and the free relay.
				const apiKey = auth === 'wallet' || auth === 'none' ? undefined : await getApiKey.call(this, i);
				if (auth === 'apiKey' && !apiKey) {
					throw new NodeOperationError(
						this.getNode(),
						'Authentication is set to "API Key" but no ' + KEY_CRED + ' is selected on this node. Select or create one, or set Authentication to "None" to use the free allowance. Nothing was sent or charged.',
						{ itemIndex: i },
					);
				}
				const useWallet = auth !== 'none';
				if (apiKey) {
					const r = await keyCall.call(this, operation as KeyOp, i, apiKey);
					for (const it of r) out.push({ ...it, pairedItem: { item: i } });
					continue;
				}
				if (operation === 'extract' || operation === 'render') {
					const r = await readPage.call(this, operation, i, signedAtomic, useWallet);
					signedAtomic = r.signedAtomic;
					out.push({ json: r.json, pairedItem: { item: i } });
					continue;
				}
				if (operation === 'searchAndRead' || operation === 'news' || operation === 'screenshot') {
					const hasWallet = useWallet && (await hasWalletCredential.call(this));
					if (hasWallet) {
						const r = await directPaid.call(this, operation as 'searchAndRead' | 'news' | 'screenshot', i, signedAtomic);
						signedAtomic = r.signedAtomic;
						out.push({ json: r.json, ...(r.binary ? { binary: r.binary } : {}), pairedItem: { item: i } });
					} else {
						const r = await freeLifeTool.call(this, operation as 'searchAndRead' | 'news' | 'screenshot', i);
						out.push({ json: r.json, ...(r.binary ? { binary: r.binary } : {}), pairedItem: { item: i } });
					}
					continue;
				}
				const query = (this.getNodeParameter('query', i) as string).trim();
				if (!query) throw new NodeOperationError(this.getNode(), 'Query is empty', { itemIndex: i });
				if (query.length < MIN_QUERY_CHARS) throw new NodeOperationError(this.getNode(), QUERY_TOO_SHORT_MESSAGE, { itemIndex: i });
				const maxResults = this.getNodeParameter('maxResults', i, 5) as number;
				const split = this.getNodeParameter('split', i, false) as boolean;
				let res: IDataObject;
				try {
					res = await this.helpers.httpRequest({
						method: 'POST',
						url: FREE_RELAY_URL,
						body: { query, max_results: maxResults },
						headers: { 'X-Agent-Client': CLIENT_TAG },
						json: true,
						timeout: 30000,
					});
				} catch (e) {
					const err = e as { httpCode?: unknown; statusCode?: unknown; response?: { status?: unknown } };
					const status = err?.httpCode ?? err?.response?.status ?? err?.statusCode;
					if (String(status) === '429' || String(status) === '402') throw new NodeOperationError(this.getNode(), LIMIT_MESSAGE, { itemIndex: i });
					const code = Number(status);
					if (code >= 400 && code < 500 && code !== 408) {
						throw new NodeOperationError(
							this.getNode(),
							`AgentSearch rejected the request (HTTP ${code}). Fix the input before retrying; retrying the same request will fail again.`,
							{ itemIndex: i },
						);
					}
					throw new NodeApiError(this.getNode(), e as JsonObject, { itemIndex: i });
				}
				if (res && typeof res === 'object') delete res.provider;
				if (split) {
					for (const r of (res?.results as IDataObject[] | undefined) ?? []) out.push({ json: { query, ...r }, pairedItem: { item: i } });
				} else {
					out.push({ json: res, pairedItem: { item: i } });
				}
			} catch (e) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (e as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), e as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}

class AgentSearchV2 implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AgentSearch',
		name: 'agentSearch',
		icon: { light: 'file:agentsearch.svg', dark: 'file:agentsearch.dark.svg' },
		group: ['transform'],
		version: 2,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Free live web search for AI agents, plus News Search ($0.003), page Extract ($0.002), JavaScript Render ($0.005), Screenshot ($0.004), and Search + Read ($0.005) per call via a card-paid API key or x402',
		defaults: { name: 'AgentSearch' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				// 0.9.0: exactly one credential at a time, chosen with the Authentication selector.
				name: 'agentSearchApiKeyApi',
				required: false,
				displayOptions: { show: { authentication: ['apiKey'] } },
			},
			{
				name: 'agentSearchWalletApi',
				required: false,
				testedBy: 'agentSearchWalletTest',
				displayOptions: { show: { authentication: ['wallet'] } },
			},
		],
		properties: [
			{
				// 0.9.0: one credential at a time. 'none' uses the free relay only.
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'API Key (Card-Paid)', value: 'apiKey', description: 'Bill every operation from a prepaid AgentSearch API key bought by card (no wallet)' },
					{ name: 'None (Free)', value: 'none', description: 'No credential: use the free allowances only' },
					{ name: 'Wallet', value: 'wallet', description: 'Pay per call in USDC on Base with an AgentSearch Wallet API credential' },
				],
				default: 'none',
			},
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Page', value: 'page', description: 'Read or capture one page: Extract, Render or Screenshot' },
					{ name: 'Search', value: 'search', description: 'Search the web or recent news, optionally reading the top pages' },
				],
				default: 'search',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['search'] } },
				options: [
					{ name: 'Free', value: 'freeSearch', action: 'Search the web for free', description: 'Up to 5 results, 25 free searches per IP in total, no key ($0.003 per call from your balance with a card-paid API key)' },
					{
						name: 'News',
						value: 'news',
						action: 'Search recent news',
						description: 'Recent news articles with date, source and snippet ($0.003 per call, not charged when no results; API key or wallet credential)',
					},
					{
						name: 'Search and Read',
						value: 'searchAndRead',
						action: 'Search and read top pages',
						description: 'Search the live web and return the top pages\' text in one paid call ($0.005, charged only when at least one page returns text; API key or wallet credential)',
					},
				],
				default: 'freeSearch',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['page'] } },
				options: [
					{
						name: 'Extract',
						value: 'extract',
						action: 'Extract a page as markdown',
						description: 'Read a page as clean markdown or text ($0.002 per call, API key or wallet credential)',
					},
					{
						name: 'Render',
						value: 'render',
						action: 'Render a dynamic page',
						description: 'Load a JavaScript-heavy page in a headless browser and read it ($0.005 per call, API key or wallet credential)',
					},
					{
						name: 'Screenshot',
						value: 'screenshot',
						action: 'Take a screenshot of a page',
						description: 'Capture a page in a real headless browser as a PNG or JPEG binary ($0.004 per call, failed captures not charged; API key or wallet credential)',
					},
				],
				default: 'extract',
			},
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'latest n8n release',
				displayOptions: { show: { operation: ['freeSearch', 'searchAndRead', 'news'] } },
			},
			{
				displayName: 'Max Results',
				name: 'maxResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 5 },
				default: 5,
				displayOptions: { show: { operation: ['freeSearch'] } },
			},
			{
				displayName: 'Max Results',
				name: 'newsMaxResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 10 },
				default: 5,
				description: 'How many news articles to return (default 5, max 10)',
				displayOptions: { show: { operation: ['news'] } },
			},
			{
				displayName: 'Number of Results to Read',
				name: 'numResults',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 5 },
				default: 3,
				description: 'How many top search results to read (default 3, max 5)',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Split Results Into Items',
				name: 'split',
				type: 'boolean',
				default: false,
				description: 'Whether to output one item per result instead of one item with a results array',
				displayOptions: { show: { operation: ['freeSearch'] } },
			},
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'https://example.com/article',
				description: 'Absolute public http(s) URL of the page to read',
				displayOptions: { show: { operation: ['extract', 'render', 'screenshot'] } },
			},
			{
				displayName: 'Formats',
				name: 'extractFormats',
				type: 'multiOptions',
				options: [
					{ name: 'Markdown', value: 'markdown' },
					{ name: 'Text', value: 'text' },
				],
				default: ['markdown'],
				description: 'Renderings to return',
				displayOptions: { show: { operation: ['extract'] } },
			},
			{
				displayName: 'Formats',
				name: 'renderFormats',
				type: 'multiOptions',
				options: [
					{ name: 'HTML', value: 'html' },
					{ name: 'Links', value: 'links' },
					{ name: 'Markdown', value: 'markdown' },
					{ name: 'Text', value: 'text' },
				],
				default: ['markdown'],
				description: 'Renderings of the rendered page to return',
				displayOptions: { show: { operation: ['render'] } },
			},
			{
				displayName: 'Max Characters',
				name: 'maxChars',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100000 },
				default: 20000,
				description: 'Cap on returned characters per format',
				displayOptions: { show: { operation: ['extract', 'render'] } },
			},
			{
				displayName: 'Max Characters Per Page',
				name: 'searchAndReadMaxChars',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 20000 },
				default: 8000,
				description: 'Cap on returned characters of page text per result (default 8000, max 20000)',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Render Fallback',
				name: 'renderFallback',
				type: 'boolean',
				default: false,
				description: 'Whether to render at most one thin page in the same $0.005 call if extract returns little text',
				displayOptions: { show: { operation: ['searchAndRead'] } },
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				description: 'Optional search filters (direct x402 API)',
				displayOptions: { show: { operation: ['news', 'searchAndRead'] } },
				options: [
					{ displayName: 'Country', name: 'country', type: 'string', default: '', placeholder: 'us', description: '2-letter ISO 3166-1 country code, e.g. us, gb, de' },
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', placeholder: '2026-11-01', description: 'Only results on or after this date (YYYY-MM-DD). Do not combine with Freshness.' },
					{ displayName: 'Date To', name: 'date_to', type: 'string', default: '', placeholder: '2026-11-12', description: 'Only results on or before this date (YYYY-MM-DD)' },
					{ displayName: 'Exclude Domains', name: 'exclude_domains', type: 'string', default: '', placeholder: 'pinterest.com, quora.com', description: 'Comma-separated domains to never return (up to 5)' },
					{
						displayName: 'Freshness',
						name: 'freshness',
						type: 'options',
						options: [
							{ name: 'Past Day', value: 'day' },
							{ name: 'Past Week', value: 'week' },
							{ name: 'Past Month', value: 'month' },
							{ name: 'Past Year', value: 'year' },
						],
						default: 'week',
						description: 'Only results from this recent period',
					},
					{ displayName: 'Include Domains', name: 'include_domains', type: 'string', default: '', placeholder: 'reuters.com, apnews.com', description: 'Comma-separated domains to search only (up to 5, subdomains included)' },
					{ displayName: 'Language', name: 'language', type: 'string', default: '', placeholder: 'en', description: 'ISO 639-1 language, e.g. en, es or pt-BR' },
				],
			},
			{
				displayName: 'Image Format',
				name: 'screenshotFormat',
				type: 'options',
				options: [
					{ name: 'PNG', value: 'png' },
					{ name: 'JPEG', value: 'jpeg' },
				],
				default: 'png',
				displayOptions: { show: { operation: ['screenshot'] } },
			},
			{
				displayName: 'Options',
				name: 'screenshotOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['screenshot'] } },
				options: [
					{ displayName: 'Binary Property', name: 'binaryProperty', type: 'string', default: 'data', description: 'Name of the binary property to write the image to' },
					{ displayName: 'Full Page', name: 'fullPage', type: 'boolean', default: false, description: 'Whether to capture the whole page (clipped at 4000 px tall) instead of the viewport' },
					{ displayName: 'Viewport Height', name: 'height', type: 'number', typeOptions: { minValue: 240, maxValue: 1600 }, default: 800, description: 'Viewport height in CSS pixels (240-1600)' },
					{ displayName: 'Viewport Width', name: 'width', type: 'number', typeOptions: { minValue: 320, maxValue: 1920 }, default: 1280, description: 'Viewport width in CSS pixels (320-1920; e.g. 390 for mobile)' },
				],
			},
			{
				displayName: 'Options',
				name: 'renderOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['render'] } },
				options: [
					{
						displayName: 'Block Resources',
						name: 'block',
						type: 'multiOptions',
						options: [
							{ name: 'Font', value: 'font' },
							{ name: 'Image', value: 'image' },
							{ name: 'Media', value: 'media' },
							{ name: 'Stylesheet', value: 'stylesheet' },
						],
						default: ['media', 'font'],
						description: 'Resource types to block while rendering',
					},
					{
						displayName: 'Full Page Screenshot',
						name: 'fullPage',
						type: 'boolean',
						default: false,
						description: 'Whether to capture the full page height (clipped to 4000 px) when taking a screenshot',
					},
					{
						displayName: 'Screenshot',
						name: 'screenshot',
						type: 'boolean',
						default: false,
						description: 'Whether to also capture a screenshot, returned as base64',
					},
					{
						displayName: 'Wait For Selector',
						name: 'waitForSelector',
						type: 'string',
						default: '',
						description: 'CSS selector to wait for (at most 1.5 s) before reading the page',
					},
					{
						displayName: 'Wait Milliseconds',
						name: 'waitMs',
						type: 'number',
						typeOptions: { minValue: 0, maxValue: 1500 },
						default: 0,
						description: 'Extra fixed wait after load (0-1500 ms)',
					},
					{
						displayName: 'Wait Until',
						name: 'waitUntil',
						type: 'options',
						options: [
							{ name: 'DOM Content Loaded', value: 'domcontentloaded' },
							{ name: 'Load', value: 'load' },
							{ name: 'Network Idle', value: 'networkidle' },
						],
						default: 'domcontentloaded',
						description: 'Navigation event to wait for before reading the page',
					},
				],
			},
		],
	};


	private readonly v1 = new AgentSearchV1();

	methods = this.v1.methods;

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return AgentSearchV1.prototype.execute.call(this);
	}
}


/**
 * 0.9.0: versioned node. Version 1 keeps the original flat Operation list and credential behavior for
 * workflows saved before 0.9.0; version 2 (default for new nodes) adds the Authentication selector and
 * groups the operations under the Search and Page resources. Both versions share the same execute().
 */
export class AgentSearch extends VersionedNodeType {
	constructor() {
		const v1 = new AgentSearchV1();
		super(
			{ 1: v1, 2: new AgentSearchV2() },
			{
				displayName: 'AgentSearch',
				name: 'agentSearch',
				icon: v1.description.icon,
				group: ['transform'],
				description: v1.description.description,
				defaultVersion: 2,
			},
		);
	}
}

function buildBody(this: IExecuteFunctions, op: PageOperation, i: number): IDataObject {
	const url = String(this.getNodeParameter('url', i) ?? '').trim();
	if (!/^https?:\/\/\S+$/i.test(url)) throw new NodeOperationError(this.getNode(), 'URL must be an absolute http(s) URL', { itemIndex: i });
	const maxChars = this.getNodeParameter('maxChars', i, 20000) as number;
	if (op === 'extract') {
		const formats = this.getNodeParameter('extractFormats', i, ['markdown']) as string[];
		return { url, formats: formats?.length ? formats : ['markdown'], max_chars: maxChars };
	}
	const formats = this.getNodeParameter('renderFormats', i, ['markdown']) as string[];
	const o = this.getNodeParameter('renderOptions', i, {}) as IDataObject;
	const body: IDataObject = { url, formats: formats?.length ? formats : ['markdown'], max_chars: maxChars };
	if (o.waitUntil) body.wait_until = o.waitUntil;
	if (typeof o.waitForSelector === 'string' && o.waitForSelector.trim()) body.wait_for_selector = o.waitForSelector.trim();
	if (typeof o.waitMs === 'number' && o.waitMs > 0) body.wait_ms = o.waitMs;
	if (Array.isArray(o.block)) body.block = o.block;
	if (o.screenshot === true) body.screenshot = true;
	if (o.fullPage === true) body.full_page = true;
	return body;
}

async function post(this: IExecuteFunctions, url: string, body: IDataObject, headers: IDataObject = {}): Promise<FullResponse> {
	const req: IHttpRequestOptions = {
		method: 'POST',
		url,
		body,
		headers: { 'X-Agent-Client': CLIENT_TAG, accept: 'application/json', ...headers },
		json: true,
		timeout: 60000,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	return (await this.helpers.httpRequest(req)) as FullResponse;
}

async function readPage(
	this: IExecuteFunctions,
	op: PageOperation,
	i: number,
	signedBefore: bigint,
	useWallet = true,
): Promise<{ json: IDataObject; signedAtomic: bigint }> {
	const body = buildBody.call(this, op, i);
	let creds: ICredentialDataDecryptedObject | undefined;
	try {
		// 0.9.0: Authentication "None" never reads the wallet credential.
		creds = useWallet ? await this.getCredentials<ICredentialDataDecryptedObject>('agentSearchWalletApi', i) : undefined;
	} catch {
		creds = undefined; // no wallet credential attached: use the free allowance if the relay offers one
	}

	if (!creds?.privateKey) {
		const { path } = PORTAL_SERVICES[op];
		const res = await post.call(this, `${RELAY_BASE_URL}${path}`, body);
		if (res.statusCode >= 200 && res.statusCode < 300) {
			const data = res.body && typeof res.body === 'object' ? (res.body as IDataObject) : { result: res.body as string };
			delete data.provider;
			return { json: { ...data, free_trial: true }, signedAtomic: signedBefore };
		}
		if (res.statusCode === 429) throw new NodeOperationError(this.getNode(), trialLimitMessage(op), { itemIndex: i });
		if ([401, 402, 403, 404, 405].includes(res.statusCode)) throw new NodeOperationError(this.getNode(), paidOnlyMessage(op), { itemIndex: i });
		throw new NodeOperationError(this.getNode(), `AgentSearch free ${op} failed (HTTP ${res.statusCode}): ${errorText(res.body)}`, { itemIndex: i });
	}

	let key: bigint;
	try {
		key = parsePrivateKey(String(creds.privateKey));
	} catch (e) {
		throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
	}
	const capUsd = Number(creds.maxSpendPerRunUsd ?? 1);
	const capAtomic = BigInt(Math.round((Number.isFinite(capUsd) && capUsd > 0 ? capUsd : 1) * 1_000_000));
	const remaining = capAtomic - signedBefore;
	// 0.5.0: direct is the default; only an explicit 'pocket' uses the Pocket portal.
	const direct = creds.paymentRoute !== 'pocket';
	const hardCap = direct ? DIRECT_MAX_PER_CALL_ATOMIC : MAX_PER_CALL_ATOMIC;
	const payee = direct ? DIRECT_PAYEE : PORTAL_PAYEE;
	const ceiling = remaining < hardCap ? remaining : hardCap;
	if (ceiling <= 0n) {
		throw new NodeOperationError(
			this.getNode(),
			`Spend cap reached for this run: ${atomicToUsd(signedBefore)} of ${atomicToUsd(capAtomic)} signed. Raise "Max Spend per Run" on the AgentSearch Wallet API credential to spend more. Nothing was signed.`,
			{ itemIndex: i },
		);
	}

	const { serviceId, path } = PORTAL_SERVICES[op];
	const url = direct ? `${DIRECT_URL}/x402/v1/${op}` : `${PORTAL_URL}/v1/${serviceId}${path}`;
	const expectRes = direct ? `/x402/v1/${op}` : `/v1/${serviceId}`;
	// The direct API reads only {url}; other options are dropped (and reported).
	const dropped = direct ? Object.keys(body).filter((k) => k !== 'url') : [];
	const sendBody: IDataObject = direct ? { url: body.url } : body;

	// 1) Unpaid request: expect 402 with the PAYMENT-REQUIRED terms.
	const unpaid = await post.call(this, url, sendBody);
	if (unpaid.statusCode !== 402) {
		throw new NodeOperationError(
			this.getNode(),
			`${direct ? 'The AgentSearch x402 API' : 'The payment portal'} answered ${unpaid.statusCode} before payment: ${errorText(unpaid.body)}. Nothing was signed.`,
			{ itemIndex: i },
		);
	}
	let required: PaymentRequired;
	try {
		required = decodeBase64Json<PaymentRequired>(headerOf(unpaid.headers, 'payment-required') ?? '');
	} catch {
		throw new NodeOperationError(this.getNode(), "The portal's 402 is not valid x402 v2. Nothing was signed.", { itemIndex: i });
	}
	if (required?.x402Version !== 2) throw new NodeOperationError(this.getNode(), 'Unsupported x402 version. Nothing was signed.', { itemIndex: i });
	const resUrl = String(required.resource?.url ?? '');
	if (!resUrl.replace(/\/+$/, '').endsWith(expectRes)) {
		throw new NodeOperationError(this.getNode(), `The 402 is for ${resUrl}, not ${expectRes}. Nothing was signed.`, { itemIndex: i });
	}

	// 2) Every limit is checked before signing.
	let accepted;
	try {
		accepted = selectAccept(required.accepts, ceiling, payee);
	} catch (e) {
		throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
	}
	const amount = BigInt(accepted.amount);
	const { payload, from } = createPaymentPayload(required, accepted, key);
	const signedAtomic = signedBefore + amount; // counted at signing: a signed authorization may be settled

	// 3) Retry once with PAYMENT-SIGNATURE.
	let paid: FullResponse;
	try {
		paid = await post.call(this, url, sendBody, { 'PAYMENT-SIGNATURE': encodePaymentHeader(payload) });
	} catch (e) {
		throw new NodeOperationError(
			this.getNode(),
			`A payment of ${atomicToUsd(amount)} was signed but the paid request failed (${(e as Error).message}). It may or may not be settled; check the wallet before retrying.`,
			{ itemIndex: i },
		);
	}
	if (paid.statusCode < 200 || paid.statusCode >= 300) {
		throw new NodeOperationError(
			this.getNode(),
			`${direct ? 'The AgentSearch x402 API' : 'The portal'} answered ${paid.statusCode}: ${errorText(paid.body)}. A non-2xx answer is not settled, so you should not be charged.`,
			{ itemIndex: i },
		);
	}
	let receipt: { success?: boolean; transaction?: string } | undefined;
	const rh = headerOf(paid.headers, 'payment-response');
	if (rh) {
		try {
			receipt = decodeBase64Json(rh);
		} catch {
			receipt = undefined;
		}
	}
	const envelope = (paid.body ?? {}) as { data?: IDataObject; portal?: IDataObject };
	const data = direct
		? (paid.body && typeof paid.body === 'object' ? (paid.body as IDataObject) : { result: paid.body as string })
		: envelope.data && typeof envelope.data === 'object' ? envelope.data : {};
	const tx = receipt?.transaction || null;
	const payment: IDataObject = {
		amount_usd: atomicToUsd(amount),
		amount_atomic: amount.toString(),
		asset: 'USDC',
		asset_address: USDC_BASE,
		network: BASE_NETWORK,
		pay_to: payee,
		payer: from,
		service_id: serviceId,
		route: direct ? 'agentsearch-x402-direct' : 'pocket',
		...(dropped.length ? { dropped_fields: dropped } : {}),
		settled: receipt?.success ?? false,
		transaction: tx,
		...(tx ? { explorer: `https://basescan.org/tx/${tx}` } : {}),
		run_spent_usd: atomicToUsd(signedAtomic),
	};
	return { json: { ...data, payment, portal: direct ? null : envelope.portal ?? null }, signedAtomic };
}

type DirectOp = 'searchAndRead' | 'news' | 'screenshot';
export const DIRECT_OPS: Record<DirectOp, { path: string; label: string; price: string; when: string }> = {
	searchAndRead: { path: 'search_and_read', label: 'Search and Read', price: '$0.005', when: 'charged only when at least one page returns text' },
	news: { path: 'news', label: 'News Search', price: '$0.003', when: 'not charged when there are no results' },
	screenshot: { path: 'screenshot', label: 'Screenshot', price: '$0.004', when: 'failed captures are not charged' },
};

const domainList = (v: unknown): string[] =>
	String(v ?? '')
		.split(',')
		.map((d) => d.trim())
		.filter(Boolean)
		.slice(0, 5);

export function filtersBody(raw: IDataObject | undefined): IDataObject {
	const f = raw ?? {};
	const out: IDataObject = {};
	for (const k of ['freshness', 'date_from', 'date_to', 'country', 'language']) {
		const v = String(f[k] ?? '').trim();
		if (v) out[k] = k === 'country' ? v.toLowerCase() : v;
	}
	for (const k of ['include_domains', 'exclude_domains']) {
		const v = domainList(f[k]);
		if (v.length) out[k] = v;
	}
	return out;
}


/**
 * 0.9.0: node version 2 has an Authentication selector ('apiKey' | 'wallet' | 'none') so only one credential
 * is used at a time. Workflows saved with node version 1 do not store it: they return 'legacy' and keep the
 * 0.8.x behavior (API key if set, else wallet if set, else free relay).
 */
type AuthMode = 'legacy' | 'apiKey' | 'wallet' | 'none';
function authMode(this: IExecuteFunctions, i: number): AuthMode {
	let value: unknown;
	try {
		value = this.getNodeParameter('authentication', i, '');
	} catch {
		value = '';
	}
	return value === 'apiKey' || value === 'wallet' || value === 'none' ? value : 'legacy';
}

async function hasWalletCredential(this: IExecuteFunctions): Promise<boolean> {
	try {
		const cred = await this.getCredentials('agentSearchWalletApi');
		return Boolean(cred && (cred.privateKey || cred.walletPrivateKey));
	} catch {
		return false;
	}
}

async function freeLifeTool(
	this: IExecuteFunctions,
	op: DirectOp,
	i: number,
): Promise<{ json: IDataObject; binary?: IBinaryKeyData }> {
	const meta = DIRECT_OPS[op];
	let body: IDataObject;
	if (op === 'screenshot') {
		const url = String(this.getNodeParameter('url', i) ?? '').trim();
		if (!/^https?:\/\//i.test(url)) throw new NodeOperationError(this.getNode(), 'URL must be an absolute http(s) URL', { itemIndex: i });
		const format = this.getNodeParameter('screenshotFormat', i, 'png') as string;
		const o = (this.getNodeParameter('screenshotOptions', i, {}) ?? {}) as IDataObject;
		body = { url, format };
		if (o.full_page === true || o.fullPage === true) body.full_page = true;
		if (o.viewport && typeof o.viewport === 'object') body.viewport = o.viewport;
	} else if (op === 'news') {
		const query = (this.getNodeParameter('query', i) as string).trim();
		if (!query) throw new NodeOperationError(this.getNode(), 'Query is empty', { itemIndex: i });
		if (query.length < MIN_QUERY_CHARS) throw new NodeOperationError(this.getNode(), QUERY_TOO_SHORT_MESSAGE, { itemIndex: i });
		const maxResults = this.getNodeParameter('newsMaxResults', i, 5) as number;
		body = { query, max_results: maxResults };
	} else {
		const query = (this.getNodeParameter('query', i) as string).trim();
		if (!query) throw new NodeOperationError(this.getNode(), 'Query is empty', { itemIndex: i });
		if (query.length < MIN_QUERY_CHARS) throw new NodeOperationError(this.getNode(), QUERY_TOO_SHORT_MESSAGE, { itemIndex: i });
		const numResults = this.getNodeParameter('numResults', i, 3) as number;
		const maxChars = this.getNodeParameter('searchAndReadMaxChars', i, 8000) as number;
		body = { query, num_results: numResults, max_chars: maxChars };
		const rf = this.getNodeParameter('renderFallback', i, false) as boolean;
		if (rf) body.render_fallback = true;
	}
	let res: IDataObject;
	try {
		res = await this.helpers.httpRequest({
			method: 'POST',
			url: `${RELAY_BASE_URL}/v1/${meta.path}`,
			body,
			headers: { 'X-Agent-Client': CLIENT_TAG },
			json: true,
			timeout: op === 'screenshot' || op === 'searchAndRead' ? 60000 : 30000,
		});
	} catch (e) {
		const err = e as { httpCode?: unknown; statusCode?: unknown; response?: { status?: unknown } };
		const status = err?.httpCode ?? err?.response?.status ?? err?.statusCode;
		if (String(status) === '429' || String(status) === '402') {
			throw new NodeOperationError(this.getNode(), LIFE_LIMIT_MESSAGES[op], { itemIndex: i });
		}
		const code = Number(status);
		if (code >= 400 && code < 500 && code !== 408) {
			throw new NodeOperationError(
				this.getNode(),
				`AgentSearch rejected the request (HTTP ${code}). Fix the input before retrying; retrying the same request will fail again.`,
				{ itemIndex: i },
			);
		}
		throw new NodeApiError(this.getNode(), e as JsonObject, { itemIndex: i });
	}
	if (res && typeof res === 'object') delete res.provider;
	if (op === 'screenshot') {
		const shot = (res as IDataObject).screenshot as IDataObject | undefined;
		if (shot && typeof shot.base64 === 'string' && shot.base64) {
			const format = shot.format === 'jpeg' || shot.format === 'jpg' ? 'jpeg' : 'png';
			const binary: IBinaryKeyData = {
				data: {
					data: String(shot.base64),
					mimeType: `image/${format}`,
					fileName: `screenshot.${format === 'jpeg' ? 'jpg' : 'png'}`,
				},
			};
			const metaShot: IDataObject = { ...shot };
			delete metaShot.base64;
			return { json: { ...res, screenshot: { ...metaShot, returned_as: 'binary data' } }, binary };
		}
	}
	return { json: res };
}

function directBody(this: IExecuteFunctions, op: DirectOp, i: number): IDataObject {
	let body: IDataObject;
	if (op === 'screenshot') {
		const url = String(this.getNodeParameter('url', i) ?? '').trim();
		if (!/^https?:\/\//i.test(url)) throw new NodeOperationError(this.getNode(), 'URL must be an absolute http(s) URL', { itemIndex: i });
		const format = this.getNodeParameter('screenshotFormat', i, 'png') as string;
		const o = (this.getNodeParameter('screenshotOptions', i, {}) ?? {}) as IDataObject;
		body = { url, format };
		if (o.fullPage === true) body.full_page = true;
		if (o.width || o.height) body.viewport = { ...(o.width ? { width: Number(o.width) } : {}), ...(o.height ? { height: Number(o.height) } : {}) };
	} else {
		const query = String(this.getNodeParameter('query', i) ?? '').trim();
		if (!query) throw new NodeOperationError(this.getNode(), 'Query is empty', { itemIndex: i });
		if (query.length < MIN_QUERY_CHARS) throw new NodeOperationError(this.getNode(), QUERY_TOO_SHORT_MESSAGE, { itemIndex: i });
		body = { query };
		if (op === 'news') {
			const n = this.getNodeParameter('newsMaxResults', i, 5) as number;
			if (n) body.max_results = n;
		} else {
			const numResults = this.getNodeParameter('numResults', i, 3) as number;
			const maxChars = this.getNodeParameter('searchAndReadMaxChars', i, 8000) as number;
			const renderFallback = this.getNodeParameter('renderFallback', i, false) as boolean;
			if (numResults) body.num_results = numResults;
			if (maxChars) body.max_chars = maxChars;
			if (renderFallback) body.render_fallback = true;
		}
		Object.assign(body, filtersBody(this.getNodeParameter('filters', i, {}) as IDataObject));
	}

	return body;
}

async function directPaid(
	this: IExecuteFunctions,
	op: DirectOp,
	i: number,
	signedBefore: bigint,
): Promise<{ json: IDataObject; binary?: IBinaryKeyData; signedAtomic: bigint }> {
	const meta = DIRECT_OPS[op];
	const body = directBody.call(this, op, i);

	let creds: ICredentialDataDecryptedObject | undefined;
	try {
		creds = await this.getCredentials<ICredentialDataDecryptedObject>('agentSearchWalletApi', i);
	} catch {
		creds = undefined;
	}
	if (!creds?.privateKey) {
		throw new NodeOperationError(
			this.getNode(),
			`${meta.label} is a paid operation (${meta.price} per call in USDC on Base via x402, ${meta.when}) and no wallet credential is set, so nothing was paid. It is not on the free relay. ` + WALLET_SETUP,
			{ itemIndex: i },
		);
	}
	if (creds.paymentRoute === 'pocket') {
		throw new NodeOperationError(
			this.getNode(),
			`${meta.label} is available only on AgentSearch's own x402 API (${meta.price} per call, ${meta.when}). Set Payment Route to Direct (the default) on the AgentSearch Wallet API credential. Pocket does not offer this operation. Nothing was signed.`,
			{ itemIndex: i },
		);
	}

	let key: bigint;
	try {
		key = parsePrivateKey(String(creds.privateKey));
	} catch (e) {
		throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
	}
	const capUsd = Number(creds.maxSpendPerRunUsd ?? 1);
	const capAtomic = BigInt(Math.round((Number.isFinite(capUsd) && capUsd > 0 ? capUsd : 1) * 1_000_000));
	const remaining = capAtomic - signedBefore;
	const hardCap = DIRECT_MAX_PER_CALL_ATOMIC;
	const payee = DIRECT_PAYEE;
	const ceiling = remaining < hardCap ? remaining : hardCap;
	if (ceiling <= 0n) {
		throw new NodeOperationError(
			this.getNode(),
			`Spend cap reached for this run: ${atomicToUsd(signedBefore)} of ${atomicToUsd(capAtomic)} signed. Raise "Max Spend per Run" on the AgentSearch Wallet API credential to spend more. Nothing was signed.`,
			{ itemIndex: i },
		);
	}

	const url = `${DIRECT_URL}/x402/v1/${meta.path}`;
	const expectRes = `/x402/v1/${meta.path}`;
	const unpaid = await post.call(this, url, body);
	if (unpaid.statusCode !== 402) {
		throw new NodeOperationError(
			this.getNode(),
			`The AgentSearch x402 API answered ${unpaid.statusCode} before payment: ${errorText(unpaid.body)}. Nothing was signed.`,
			{ itemIndex: i },
		);
	}
	let required: PaymentRequired;
	try {
		required = decodeBase64Json<PaymentRequired>(headerOf(unpaid.headers, 'payment-required') ?? '');
	} catch {
		throw new NodeOperationError(this.getNode(), "The portal's 402 is not valid x402 v2. Nothing was signed.", { itemIndex: i });
	}
	if (required?.x402Version !== 2) throw new NodeOperationError(this.getNode(), 'Unsupported x402 version. Nothing was signed.', { itemIndex: i });
	const resUrl = String(required.resource?.url ?? '');
	if (!resUrl.replace(/\/+$/, '').endsWith(expectRes)) {
		throw new NodeOperationError(this.getNode(), `The 402 is for ${resUrl}, not ${expectRes}. Nothing was signed.`, { itemIndex: i });
	}

	let accepted;
	try {
		accepted = selectAccept(required.accepts, ceiling, payee);
	} catch (e) {
		const msg = (e as Error).message;
		if (ceiling < hardCap && ceiling === remaining) {
			throw new NodeOperationError(this.getNode(), msg, { itemIndex: i });
		}
		if (ceiling < 15000n) {
			throw new NodeOperationError(
				this.getNode(),
				`${msg} ${meta.label} costs ${meta.price}; raise "Max Spend per Run" or the per-call ceiling to at least 20000 atomic units ($0.020). Nothing was signed.`,
				{ itemIndex: i },
			);
		}
		throw new NodeOperationError(this.getNode(), msg, { itemIndex: i });
	}
	const amount = BigInt(accepted.amount);
	const { payload, from } = createPaymentPayload(required, accepted, key);
	const signedAtomic = signedBefore + amount;

	let paid: FullResponse;
	try {
		paid = await post.call(this, url, body, { 'PAYMENT-SIGNATURE': encodePaymentHeader(payload) });
	} catch (e) {
		throw new NodeOperationError(
			this.getNode(),
			`A payment of ${atomicToUsd(amount)} was signed but the paid request failed (${(e as Error).message}). It may or may not be settled; check the wallet before retrying.`,
			{ itemIndex: i },
		);
	}
	if (paid.statusCode < 200 || paid.statusCode >= 300) {
		throw new NodeOperationError(
			this.getNode(),
			`The AgentSearch x402 API answered ${paid.statusCode}: ${errorText(paid.body)}. A non-2xx answer is not settled, so you should not be charged.`,
			{ itemIndex: i },
		);
	}
	let receipt: { success?: boolean; transaction?: string } | undefined;
	const rh = headerOf(paid.headers, 'payment-response');
	if (rh) {
		try {
			receipt = decodeBase64Json(rh);
		} catch {
			receipt = undefined;
		}
	}
	const data = paid.body && typeof paid.body === 'object' ? (paid.body as IDataObject) : { result: paid.body as string };
	const tx = receipt?.transaction || null;
	const payment: IDataObject = {
		amount_usd: atomicToUsd(amount),
		amount_atomic: amount.toString(),
		asset: 'USDC',
		asset_address: USDC_BASE,
		network: BASE_NETWORK,
		pay_to: payee,
		payer: from,
		service_id: meta.path,
		route: 'agentsearch-x402-direct',
		settled: receipt?.success ?? false,
		transaction: tx,
		...(tx ? { explorer: `https://basescan.org/tx/${tx}` } : {}),
		run_spent_usd: atomicToUsd(signedAtomic),
	};
	if (op === 'screenshot') {
		const shot = (data.screenshot && typeof data.screenshot === 'object' ? data.screenshot : data) as IDataObject;
		const b64 = typeof shot.base64 === 'string' ? shot.base64 : '';
		const shotMeta: IDataObject = { ...shot };
		delete shotMeta.base64;
		const json: IDataObject = { ...data, ...(data.screenshot ? { screenshot: shotMeta } : shotMeta), payment, portal: null };
		if (!data.screenshot) delete json.base64;
		if (!b64) return { json, signedAtomic };
		const o = (this.getNodeParameter('screenshotOptions', i, {}) ?? {}) as IDataObject;
		const prop = String(o.binaryProperty || 'data');
		const rawFormat = String(shot.format || body.format || 'png').toLowerCase();
		const format = rawFormat === 'jpg' || rawFormat === 'jpeg' ? 'jpeg' : 'png';
		const mimeType = `image/${format}`;
		const fileName = `screenshot.${format === 'jpeg' ? 'jpg' : format}`;
		const buf = Buffer.from(b64, 'base64');
		const bin = this.helpers.prepareBinaryData
			? await this.helpers.prepareBinaryData(buf, fileName, mimeType)
			: { data: b64, mimeType, fileName, fileExtension: format === 'jpeg' ? 'jpg' : format };
		return { json, binary: { [prop]: bin as IBinaryKeyData[string] }, signedAtomic };
	}
	return { json: { ...data, payment, portal: null }, signedAtomic };
}


// ---------------------------------------------------------------------------
// 0.8.0: card-paid prepaid API key (as_live_...). With a key, every operation calls
// https://api.agentsearchhq.com/v1/{tool} with "Authorization: Bearer <key>" and never x402 or the relay.
// The key is never logged, echoed in errors, or written to the output.
// ---------------------------------------------------------------------------

type KeyOp = 'freeSearch' | PageOperation | DirectOp;
export const KEY_OPS: Record<KeyOp, { path: string; label: string; price: string }> = {
	freeSearch: { path: 'search', label: 'Search', price: '$0.003' },
	extract: { path: 'extract', label: 'Extract', price: '$0.002' },
	render: { path: 'render', label: 'Render', price: '$0.005' },
	news: { path: 'news', label: 'News Search', price: '$0.003' },
	searchAndRead: { path: 'search_and_read', label: 'Search and Read', price: '$0.005' },
	screenshot: { path: 'screenshot', label: 'Screenshot', price: '$0.004' },
};
const KEY_CRED = '"AgentSearch Card-Paid API" credential';

async function getApiKey(this: IExecuteFunctions, i: number): Promise<string | undefined> {
	let creds: ICredentialDataDecryptedObject | undefined;
	try {
		creds = await this.getCredentials<ICredentialDataDecryptedObject>('agentSearchApiKeyApi', i);
	} catch {
		return undefined; // no API key credential attached: wallet or free relay as before
	}
	const key = String(creds?.apiKey ?? '').trim();
	if (!key) return undefined;
	if (!/^as_[A-Za-z0-9_-]+$/.test(key)) {
		throw new NodeOperationError(
			this.getNode(),
			`The ${KEY_CRED} does not look like an AgentSearch key (it should start with as_live_). Nothing was sent. Buy or replace a key: ${BUY_KEY_URL}`,
			{ itemIndex: i },
		);
	}
	return key;
}

export function keyErrorText(body: unknown): { code: string; message: string; topUp: string[] } {
	const b = (body && typeof body === 'object' ? body : {}) as IDataObject;
	let code = '';
	let message = '';
	const e = b.error as unknown;
	if (typeof e === 'string') code = e;
	else if (e && typeof e === 'object') {
		code = String((e as IDataObject).code ?? '');
		message = String((e as IDataObject).message ?? '');
	}
	if (!message && typeof b.message === 'string') message = b.message;
	if (!message && typeof b.detail === 'string') message = b.detail;
	if (!code && !message) message = errorText(body);
	const topUp = Array.isArray(b.top_up)
		? (b.top_up as unknown[])
				.map((t) => (t && typeof t === 'object' ? String((t as IDataObject).buy_url ?? '') : ''))
				.filter((u) => /^https:\/\//.test(u))
		: [];
	return { code, message: message.slice(0, 300), topUp };
}

function keyBody(this: IExecuteFunctions, op: KeyOp, i: number): { body: IDataObject; dropped: string[] } {
	if (op === 'freeSearch') {
		const query = String(this.getNodeParameter('query', i) ?? '').trim();
		if (!query) throw new NodeOperationError(this.getNode(), 'Query is empty', { itemIndex: i });
		if (query.length < MIN_QUERY_CHARS) throw new NodeOperationError(this.getNode(), QUERY_TOO_SHORT_MESSAGE, { itemIndex: i });
		return { body: { query, max_results: this.getNodeParameter('maxResults', i, 5) as number }, dropped: [] };
	}
	if (op === 'extract' || op === 'render') {
		const full = buildBody.call(this, op, i);
		// Same bodies as the direct x402 API: extract reads {url, max_chars (1-50000)}, render reads {url}.
		const body: IDataObject = { url: full.url };
		if (op === 'extract') body.max_chars = Math.min(Math.max(Number(full.max_chars) || 20000, 1), 50000);
		const dropped = Object.keys(full).filter((k) => !(k in body));
		return { body, dropped };
	}
	if (op === 'news' || op === 'searchAndRead' || op === 'screenshot') return { body: directBody.call(this, op, i), dropped: [] };
	throw new NodeOperationError(this.getNode(), `Unknown operation: ${String(op)}`, { itemIndex: i });
}

async function keyCall(this: IExecuteFunctions, op: KeyOp, i: number, apiKey: string): Promise<INodeExecutionData[]> {
	const meta = KEY_OPS[op];
	if (!meta) throw new NodeOperationError(this.getNode(), `Unknown operation: ${String(op)}`, { itemIndex: i });
	const { body, dropped } = keyBody.call(this, op, i);
	let res: FullResponse;
	try {
		res = await post.call(this, `${API_BASE_URL}/v1/${meta.path}`, body, { Authorization: `Bearer ${apiKey}` });
	} catch (e) {
		const msg = String((e as Error)?.message ?? '').split(apiKey).join('[key]');
		throw new NodeOperationError(
			this.getNode(),
			`AgentSearch ${meta.label} request failed before a reply (${msg}). Calls are charged only on success.`,
			{ itemIndex: i },
		);
	}
	const status = res.statusCode;
	if (status < 200 || status >= 300) {
		const { code, message, topUp } = keyErrorText(res.body);
		const detail = `${code}${code && message ? ': ' : ''}${message}`;
		let text: string;
		if (status === 401) {
			text = `AgentSearch rejected the API key (HTTP 401 ${detail}). Fix the key on the ${KEY_CRED} (a replaced key stops working); buy or replace one at ${BUY_KEY_URL}. Do not retry with the same key. Nothing was charged.`;
		} else if (status === 402) {
			text = `Your AgentSearch API key is out of credit (HTTP 402 ${detail}). Top up${topUp.length ? `: ${topUp.join(' , ')}` : ` at ${BUY_KEY_URL}`} (the same key keeps working after a top-up). Do not retry until you top up. Nothing was charged.`;
		} else if (status === 403) {
			text = `AgentSearch suspended this API key (HTTP 403 ${detail}). Contact AgentSearchhq@gmail.com. Do not retry. Nothing was charged.`;
		} else if (status === 429) {
			text = `AgentSearch rate limit for this API key (HTTP 429 ${detail}). Back off and retry later (per key: 600 requests a minute, 4 at a time; daily_cap means the $10.00 per UTC day default was reached). Nothing was charged.`;
		} else if (status >= 400 && status < 500 && status !== 408) {
			text = `AgentSearch rejected the request (HTTP ${status} ${detail}). Fix the input before retrying; retrying the same request will fail again. Nothing was charged.`;
		} else {
			text = `AgentSearch ${meta.label} failed (HTTP ${status} ${detail}). Failed calls are not charged.`;
		}
		throw new NodeOperationError(this.getNode(), text, { itemIndex: i });
	}

	const data: IDataObject = res.body && typeof res.body === 'object' ? { ...(res.body as IDataObject) } : { result: res.body as string };
	delete data.provider;
	const charged = headerOf(res.headers, 'x-agentsearch-charged-usd');
	const balance = headerOf(res.headers, 'x-agentsearch-balance-usd');
	const billing: IDataObject = {
		route: 'agentsearch-api-key',
		price_usd: meta.price,
		charged_usd: charged ?? null,
		balance_usd: balance ?? null,
		low_balance: String(headerOf(res.headers, 'x-agentsearch-low-balance') ?? '').toLowerCase() === 'true',
		...(dropped.length ? { dropped_fields: dropped } : {}),
	};

	if (op === 'freeSearch') {
		const split = this.getNodeParameter('split', i, false) as boolean;
		if (split) return ((data.results as IDataObject[] | undefined) ?? []).map((r) => ({ json: { query: body.query, ...r } }));
		return [{ json: { ...data, billing } }];
	}
	if (op === 'screenshot') {
		const shot = (data.screenshot && typeof data.screenshot === 'object' ? data.screenshot : data) as IDataObject;
		const b64 = typeof shot.base64 === 'string' ? shot.base64 : '';
		const shotMeta: IDataObject = { ...shot };
		delete shotMeta.base64;
		const json: IDataObject = { ...data, ...(data.screenshot ? { screenshot: shotMeta } : shotMeta), billing };
		if (!data.screenshot) delete json.base64;
		if (!b64) return [{ json }];
		const o = (this.getNodeParameter('screenshotOptions', i, {}) ?? {}) as IDataObject;
		const prop = String(o.binaryProperty || 'data');
		const rawFormat = String(shot.format || body.format || 'png').toLowerCase();
		const format = rawFormat === 'jpg' || rawFormat === 'jpeg' ? 'jpeg' : 'png';
		const mimeType = `image/${format}`;
		const fileName = `screenshot.${format === 'jpeg' ? 'jpg' : format}`;
		const buf = Buffer.from(b64, 'base64');
		const bin = this.helpers.prepareBinaryData
			? await this.helpers.prepareBinaryData(buf, fileName, mimeType)
			: { data: b64, mimeType, fileName, fileExtension: format === 'jpeg' ? 'jpg' : format };
		return [{ json, binary: { [prop]: bin as IBinaryKeyData[string] } }];
	}
	return [{ json: { ...data, billing } }];
}
