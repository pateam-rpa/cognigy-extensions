import { IZendeskAuthConfig, ZendeskAuthMethod } from "./types";

export const AUTH_METHOD_CLIENT_CREDENTIALS: ZendeskAuthMethod = "oauthClientCredentials";
export const AUTH_METHOD_ACCESS_TOKEN: ZendeskAuthMethod = "oauthAccessToken";
export const AUTH_METHOD_API_TOKEN: ZendeskAuthMethod = "apiToken";

/**
 * Node fields that let a Flow builder pick how the node authenticates.
 * Only the connection that matches the selected method is shown.
 */
export const authFields: any[] = [
	{
		key: "authMethod",
		type: "select",
		label: {
			default: "Authentication",
			deDE: "Authentifizierung",
			esES: "Autenticación"
		},
		description: {
			default: "OAuth client credentials is recommended. The access token and API token options are kept for existing setups."
		},
		defaultValue: AUTH_METHOD_CLIENT_CREDENTIALS,
		params: {
			required: true,
			options: [
				{ label: "OAuth (client credentials)", value: AUTH_METHOD_CLIENT_CREDENTIALS },
				{ label: "OAuth (access token)", value: AUTH_METHOD_ACCESS_TOKEN },
				{ label: "API token (Basic auth)", value: AUTH_METHOD_API_TOKEN }
			]
		}
	},
	{
		key: "oauthClientConnection",
		type: "connection",
		label: {
			default: "Zendesk OAuth Client Connection"
		},
		params: {
			connectionType: "zendesk-oauth-client",
			required: false
		},
		condition: {
			key: "authMethod",
			value: AUTH_METHOD_CLIENT_CREDENTIALS
		}
	},
	{
		key: "oauthTokenConnection",
		type: "connection",
		label: {
			default: "Zendesk OAuth Access Token Connection"
		},
		params: {
			connectionType: "zendesk-oauth-token",
			required: false
		},
		condition: {
			key: "authMethod",
			value: AUTH_METHOD_ACCESS_TOKEN
		}
	},
	{
		key: "apiTokenConnection",
		type: "connection",
		label: {
			default: "Zendesk API Token Connection"
		},
		params: {
			connectionType: "zendesk-api-token",
			required: false
		},
		condition: {
			key: "authMethod",
			value: AUTH_METHOD_API_TOKEN
		}
	}
];

export const authFormFields: any[] = [
	{ type: "field", key: "authMethod" },
	{ type: "field", key: "oauthClientConnection" },
	{ type: "field", key: "oauthTokenConnection" },
	{ type: "field", key: "apiTokenConnection" }
];

export const pickAuth = (config: IZendeskAuthConfig): IZendeskAuthConfig => ({
	authMethod: config.authMethod,
	oauthClientConnection: config.oauthClientConnection,
	oauthTokenConnection: config.oauthTokenConnection,
	apiTokenConnection: config.apiTokenConnection
});
