export type ZendeskAuthMethod = "oauthClientCredentials" | "oauthAccessToken" | "apiToken";

export interface IZendeskOAuthClientConnection {
	subdomain: string;
	clientId: string;
	clientSecret: string;
	scopes?: string;
}

export interface IZendeskOAuthTokenConnection {
	subdomain: string;
	accessToken: string;
}

export interface IZendeskApiTokenConnection {
	subdomain: string;
	email: string;
	apiToken: string;
}

export interface IZendeskAuthConfig {
	authMethod?: ZendeskAuthMethod | string;
	oauthClientConnection?: IZendeskOAuthClientConnection;
	oauthTokenConnection?: IZendeskOAuthTokenConnection;
	apiTokenConnection?: IZendeskApiTokenConnection;
}

export interface IStorageConfig {
	storeLocation: string;
	inputKey?: string;
	contextKey?: string;
}
