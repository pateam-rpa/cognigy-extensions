import { IConnectionSchema } from "@cognigy/extension-tools";

/**
 * OAuth client credentials grant. The extension exchanges the client ID and
 * secret for a short-lived access token and refreshes it automatically.
 */
export const zendeskOAuthClientConnection: IConnectionSchema = {
	type: "zendesk-oauth-client",
	label: "Zendesk OAuth Client Credentials",
	fields: [
		{ fieldName: "subdomain" },
		{ fieldName: "clientId" },
		{ fieldName: "clientSecret" },
		{ fieldName: "scopes" }
	]
};

/**
 * A pre-created OAuth access token, for example one created with
 * POST /api/v2/oauth/tokens. Used as-is; the extension cannot refresh it.
 */
export const zendeskOAuthTokenConnection: IConnectionSchema = {
	type: "zendesk-oauth-token",
	label: "Zendesk OAuth Access Token",
	fields: [
		{ fieldName: "subdomain" },
		{ fieldName: "accessToken" }
	]
};

/**
 * Legacy API token (Basic auth with email/token:apiToken), kept so existing
 * setups of the original extension can be moved over unchanged.
 */
export const zendeskApiTokenConnection: IConnectionSchema = {
	type: "zendesk-api-token",
	label: "Zendesk API Token",
	fields: [
		{ fieldName: "subdomain" },
		{ fieldName: "email" },
		{ fieldName: "apiToken" }
	]
};
