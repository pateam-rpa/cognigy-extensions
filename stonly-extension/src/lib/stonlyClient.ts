import axios, { AxiosRequestConfig, Method } from "axios";
import { INormalizedStonlyConnection, IStonlyConnection, IStonlyErrorBody } from "./types";
import { optionalText, requiredText } from "./validation";

const DEFAULT_REGION = "eu";
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 15000;

const REGION_BASE_URLS: Record<string, string> = {
	eu: "https://public.stonly.com/api/v3",
	us: "https://public.us.stonly.com/api/v3"
};

export interface IStonlyRequestOptions {
	method: Method;
	path: string;
	params?: Record<string, unknown>;
	data?: unknown;
	headers?: Record<string, string>;
}

const normalizeBaseUrl = (value: string | undefined, fallback: string): string => {
	const baseUrl = value && value.trim() ? value.trim() : fallback;
	return baseUrl.replace(/\/+$/, "");
};

const ensureLeadingSlash = (value: string): string => value.startsWith("/") ? value : `/${value}`;

export const normalizeRegion = (value: unknown): string => {
	const region = (optionalText(value) || DEFAULT_REGION).toLowerCase();

	if (!REGION_BASE_URLS[region]) {
		throw new Error(`Stonly Region must be one of: ${Object.keys(REGION_BASE_URLS).join(", ")}.`);
	}

	return region;
};

export const getStonlyBaseUrl = (regionValue?: unknown): string => {
	const region = normalizeRegion(regionValue);
	return REGION_BASE_URLS[region];
};

export const normalizeConnection = (connection: IStonlyConnection): INormalizedStonlyConnection => {
	const region = normalizeRegion(connection && connection.region);
	const fallbackBaseUrl = REGION_BASE_URLS[region];
	const timeoutText = optionalText(connection && connection.requestTimeoutMs);
	const requestTimeoutMs = timeoutText == null ? DEFAULT_REQUEST_TIMEOUT_MS : Number(timeoutText);

	if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < MIN_REQUEST_TIMEOUT_MS || requestTimeoutMs > MAX_REQUEST_TIMEOUT_MS) {
		throw new Error(`Request Timeout must be an integer between ${MIN_REQUEST_TIMEOUT_MS} and ${MAX_REQUEST_TIMEOUT_MS}.`);
	}

	return {
		apiKey: requiredText(connection && connection.apiKey, "Stonly API Key"),
		region,
		baseUrl: normalizeBaseUrl(connection && connection.baseUrl, fallbackBaseUrl),
		requestTimeoutMs
	};
};

export const stonlyRequest = async <T>(
	connection: IStonlyConnection,
	options: IStonlyRequestOptions
): Promise<T> => {
	const normalizedConnection = normalizeConnection(connection);
	const headers: Record<string, string> = {
		Accept: "application/json",
		...(options.headers || {})
	};

	const request: AxiosRequestConfig = {
		method: options.method,
		url: `${normalizedConnection.baseUrl}${ensureLeadingSlash(options.path)}`,
		params: options.params,
		data: options.data,
		headers,
		auth: {
			username: "cognigy",
			password: normalizedConnection.apiKey
		},
		timeout: normalizedConnection.requestTimeoutMs
	};

	const response = await axios(request);
	return response.data as T;
};

export const serializeStonlyError = (error: any): { error: Record<string, unknown> } => {
	const response = error && error.response;
	const data = response && response.data as IStonlyErrorBody;
	const body = data || {};
	const errorBody: Record<string, unknown> = {
		message: body.message || error.message || "Stonly request failed."
	};

	if (response && response.status) {
		errorBody.status = response.status;
	} else if (body.status) {
		errorBody.status = body.status;
	}

	return {
		error: errorBody
	};
};

export const isStonlyHttpStatus = (error: any, status: number): boolean => {
	return !!(error && error.response && error.response.status === status);
};
