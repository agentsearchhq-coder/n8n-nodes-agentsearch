import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties, Icon } from 'n8n-workflow';

/**
 * Card-paid prepaid AgentSearch API key (as_live_...). No wallet needed: buy credit by card at
 * https://agentsearchhq.com/pricing#card and every operation is billed from that balance at the same
 * per-call prices as x402. When set, it takes precedence over the wallet credential and the free relay.
 */
export class AgentSearchApiKeyApi implements ICredentialType {
	name = 'agentSearchApiKeyApi';

	displayName = 'AgentSearch API Key (card-paid)';

	icon: Icon = { light: 'file:agentsearch.svg', dark: 'file:agentsearch.dark.svg' };

	documentationUrl = 'https://agentsearchhq.com/docs/api-key?utm_source=n8n-nodes-agentsearch&utm_medium=package';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'as_live_...',
			description:
				'Prepaid AgentSearch API key bought by card at https://agentsearchhq.com/pricing#card ($5 minimum; no wallet or crypto). Sent only as "Authorization: Bearer" to api.agentsearchhq.com. Same per-call prices as x402: search $0.003, news $0.003, extract $0.002, render $0.005, search and read $0.005, screenshot $0.004.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: { Authorization: '=Bearer {{$credentials.apiKey}}' },
		},
	};

	// Free: GET /v1/balance only reads the balance, it never charges.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.agentsearchhq.com',
			url: '/v1/balance',
			method: 'GET',
		},
	};
}
