import axios, { AxiosRequestConfig, Method } from "axios";
import { createHash } from "crypto";
import { IZendeskAuthConfig, IZendeskOAuthClientConnection } from "./types";
import { optionalText, requiredText } from "./validation";

const REQUEST_TIMEOUT_MS = 10000;
const DEFAULT_SCOPES = "read write";
/** Refresh a cached token this long before Zendesk says it expires. */
const EXPIRY_SKEW_MS = 60 * 1000;
/** Used when Zendesk returns no expires_in (legacy clients without a default expiry). */
const FALLBACK_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_TOKENS = 100;
const NO_CACHE_HEADERS: Record<string, string> = {
	"Cache-Control": "no-cache, no-store, max-age=0",
	Pragma: "no-cache",
	Expires: "0"
};
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface IZendeskRequestOptions {
	method: Method;
	path: string;
	params?: Record<string, unknown>;
	data?: unknown;
}

interface IResolvedAuth {
	subdomain: string;
	getAuthorization: (forceRefresh: boolean) => Promise<string>;
	/** True when a 401 can be fixed by fetching a new token. */
	canRefresh: boolean;
}

interface ICachedToken {
	accessToken: string;
	expiresAt: number;
}

const tokenCache = new Map<string, ICachedToken>();
const pendingTokens = new Map<string, Promise<ICachedToken>>();

const isRecord = (value: unknown): value is Record<string, any> => {
	return !!value && typeof value === "object" && !Array.isArray(value);
};

const stringValue = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * Accepts "acme", "acme.zendesk.com" or "https://acme.zendesk.com/" and returns "acme".
 * Rejects anything else so connection values cannot point requests at other hosts.
 */
export const normalizeSubdomain = (value: unknown): string => {
	let subdomain = requiredText(value, "Zendesk subdomain").toLowerCase();

	subdomain = subdomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");

	if (subdomain.endsWith(".zendesk.com")) {
		subdomain = subdomain.slice(0, -".zendesk.com".length);
	}

	if (!SUBDOMAIN_PATTERN.test(subdomain)) {
		throw new Error("Zendesk subdomain must be the part before .zendesk.com, for example 'acme' for acme.zendesk.com.");
	}

	return subdomain;
};

export const normalizeScopes = (value: unknown): string => {
	const text = optionalText(value);

	if (!text) {
		return DEFAULT_SCOPES;
	}

	return text.split(/[\s,]+/).filter(Boolean).join(" ");
};

const cacheKey = (subdomain: string, clientId: string, clientSecret: string, scopes: string): string => {
	const secretHash = createHash("sha256").update(clientSecret).digest("hex");
	return `${subdomain}|${clientId}|${secretHash}|${scopes}`;
};

const rememberToken = (key: string, token: ICachedToken): void => {
	if (tokenCache.size >= MAX_CACHED_TOKENS && !tokenCache.has(key)) {
		const oldestKey = tokenCache.keys().next().value;
		tokenCache.delete(oldestKey);
	}

	tokenCache.set(key, token);
};

export const clearTokenCache = (): void => {
	tokenCache.clear();
	pendingTokens.clear();
};

const fetchClientCredentialsToken = async (
	subdomain: string,
	clientId: string,
	clientSecret: string,
	scopes: string
): Promise<ICachedToken> => {
	const response = await axios({
		method: "post",
		url: `https://${subdomain}.zendesk.com/oauth/tokens`,
		headers: {
			Accept: "application/json",
			"Content-Type": "application/json"
		},
		data: {
			grant_type: "client_credentials",
			client_id: clientId,
			client_secret: clientSecret,
			scope: scopes
		},
		timeout: REQUEST_TIMEOUT_MS
	});
	const body = response && response.data;
	const accessToken = isRecord(body) ? stringValue(body.access_token) : undefined;

	if (!accessToken) {
		throw new Error("Zendesk OAuth token response did not include an access_token.");
	}

	const expiresInSeconds = Number(body.expires_in);
	const ttlMs = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
		? Math.max(expiresInSeconds * 1000 - EXPIRY_SKEW_MS, 0)
		: FALLBACK_TOKEN_TTL_MS;

	return {
		accessToken,
		expiresAt: Date.now() + ttlMs
	};
};

export const getClientCredentialsToken = async (
	connection: IZendeskOAuthClientConnection,
	forceRefresh: boolean = false
): Promise<string> => {
	const subdomain = normalizeSubdomain(connection && connection.subdomain);
	const clientId = requiredText(connection && connection.clientId, "Zendesk OAuth client ID");
	const clientSecret = requiredText(connection && connection.clientSecret, "Zendesk OAuth client secret");
	const scopes = normalizeScopes(connection && connection.scopes);
	const key = cacheKey(subdomain, clientId, clientSecret, scopes);

	if (forceRefresh) {
		tokenCache.delete(key);
	} else {
		const cached = tokenCache.get(key);

		if (cached && cached.expiresAt > Date.now()) {
			return cached.accessToken;
		}
	}

	let pending = pendingTokens.get(key);

	if (!pending) {
		pending = fetchClientCredentialsToken(subdomain, clientId, clientSecret, scopes)
			.then(token => {
				rememberToken(key, token);
				return token;
			})
			.finally(() => {
				pendingTokens.delete(key);
			});
		pendingTokens.set(key, pending);
	}

	return (await pending).accessToken;
};

export const resolveAuth = (config: IZendeskAuthConfig): IResolvedAuth => {
	const authMethod = config && config.authMethod ? config.authMethod : "oauthClientCredentials";

	if (authMethod === "oauthClientCredentials") {
		const connection = config.oauthClientConnection;

		if (!connection) {
			throw new Error("Select a Zendesk OAuth Client Connection.");
		}

		return {
			subdomain: normalizeSubdomain(connection.subdomain),
			getAuthorization: async (forceRefresh: boolean) => `Bearer ${await getClientCredentialsToken(connection, forceRefresh)}`,
			canRefresh: true
		};
	}

	if (authMethod === "oauthAccessToken") {
		const connection = config.oauthTokenConnection;

		if (!connection) {
			throw new Error("Select a Zendesk OAuth Access Token Connection.");
		}

		const accessToken = requiredText(connection.accessToken, "Zendesk OAuth access token");

		return {
			subdomain: normalizeSubdomain(connection.subdomain),
			getAuthorization: async () => `Bearer ${accessToken}`,
			canRefresh: false
		};
	}

	if (authMethod === "apiToken") {
		const connection = config.apiTokenConnection;

		if (!connection) {
			throw new Error("Select a Zendesk API Token Connection.");
		}

		const email = requiredText(connection.email, "Zendesk agent email");
		const apiToken = requiredText(connection.apiToken, "Zendesk API token");
		const credentials = Buffer.from(`${email}/token:${apiToken}`).toString("base64");

		return {
			subdomain: normalizeSubdomain(connection.subdomain),
			getAuthorization: async () => `Basic ${credentials}`,
			canRefresh: false
		};
	}

	throw new Error(`Unknown Zendesk authentication method: ${authMethod}.`);
};

const ensureLeadingSlash = (value: string): string => value.startsWith("/") ? value : `/${value}`;

export const zendeskRequest = async <T = any>(
	config: IZendeskAuthConfig,
	options: IZendeskRequestOptions
): Promise<T> => {
	const auth = resolveAuth(config);
	const isGet = String(options.method).toUpperCase() === "GET";

	const send = async (forceRefresh: boolean) => {
		const request: AxiosRequestConfig = {
			method: options.method,
			url: `https://${auth.subdomain}.zendesk.com${ensureLeadingSlash(options.path)}`,
			params: options.params,
			data: options.data,
			headers: {
				Accept: "application/json",
				"Content-Type": "application/json",
				Authorization: await auth.getAuthorization(forceRefresh),
				...(isGet ? NO_CACHE_HEADERS : {})
			},
			timeout: REQUEST_TIMEOUT_MS
		};

		return axios(request);
	};

	try {
		const response = await send(false);
		return response.data as T;
	} catch (error) {
		// A cached token can be revoked before it expires; fetch a new one once.
		if (auth.canRefresh && isHttpStatus(error, 401)) {
			const response = await send(true);
			return response.data as T;
		}

		throw error;
	}
};

export const isHttpStatus = (error: any, status: number): boolean => {
	return !!(error && error.response && error.response.status === status);
};

/**
 * Turns an axios or validation error into a stable, secret-free structure.
 * Never includes the request config, which holds the Authorization header.
 */
export const serializeZendeskError = (error: any): { error: Record<string, unknown> } => {
	const response = error && error.response;
	const data = response ? response.data : undefined;
	const body = isRecord(data) ? data : {};
	const nestedError = isRecord(body.error) ? body.error : {};
	const errorBody: Record<string, unknown> = {
		message: stringValue(body.description)
			|| stringValue(nestedError.message)
			|| stringValue(body.error_description)
			|| stringValue(body.error)
			|| stringValue(nestedError.title)
			|| stringValue(error && error.message)
			|| "Zendesk request failed."
	};

	if (response && response.status) {
		errorBody.status = response.status;
	}

	const code = stringValue(body.error) || stringValue(nestedError.title) || stringValue(error && error.code);

	if (code) {
		errorBody.code = code;
	}

	if (body.details) {
		errorBody.details = body.details;
	}

	return { error: errorBody };
};
