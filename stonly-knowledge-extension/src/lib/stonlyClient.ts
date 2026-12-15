import axios, { AxiosRequestConfig, Method } from "axios";

import {
	IStonlyConnection,
	IStonlyErrorBody,
	IStonlyExportedStep,
	IStonlyGuideListResponse,
	INormalizedStonlyConnection
} from "./types";
import { optionalText, requiredText } from "./validation";

const DEFAULT_REGION = "eu";
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 15000;

const REGION_BASE_URLS: Record<string, string> = {
	eu: "https://public.stonly.com/api/v3",
	us: "https://public.us.stonly.com/api/v3"
};

interface IStonlyRequestOptions {
	method: Method;
	path: string;
	params?: Record<string, unknown>;
	context: string;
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

const serializeResponseBody = (value: unknown): string => {
	if (value === undefined || value === null) {
		return "";
	}

	if (typeof value === "string") {
		return value.slice(0, 2000);
	}

	try {
		return JSON.stringify(value).slice(0, 2000);
	} catch (_error) {
		return String(value).slice(0, 2000);
	}
};

const stonlyRequestError = (error: any, context: string): Error => {
	const response = error && error.response;
	const status = response && response.status;
	const data = response && response.data as IStonlyErrorBody;
	const body = data && serializeResponseBody(data);
	const method = error && error.config && error.config.method ? String(error.config.method).toUpperCase() : "REQUEST";
	const url = error && error.config && error.config.url ? error.config.url : "";
	const parts = [
		`Stonly request failed while ${context}.`
	];

	if (status) {
		parts.push(`Status: ${status}.`);
	}

	if (method || url) {
		parts.push(`Request: ${method} ${url}.`);
	}

	if (body) {
		parts.push(`Response: ${body}.`);
	} else if (data && data.message) {
		parts.push(`Message: ${data.message}.`);
	}

	if (!status && error && error.message) {
		parts.push(`Error: ${error.message}.`);
	}

	return new Error(parts.join(" "));
};

const request = async <T>(connection: IStonlyConnection, options: IStonlyRequestOptions): Promise<T> => {
	const normalizedConnection = normalizeConnection(connection);
	const requestConfig: AxiosRequestConfig = {
		method: options.method,
		url: `${normalizedConnection.baseUrl}${ensureLeadingSlash(options.path)}`,
		params: options.params,
		headers: {
			Accept: "application/json"
		},
		auth: {
			username: "cognigy",
			password: normalizedConnection.apiKey
		},
		timeout: normalizedConnection.requestTimeoutMs
	};

	try {
		const response = await axios(requestConfig);
		return response.data as T;
	} catch (error) {
		throw stonlyRequestError(error, options.context);
	}
};

export const listGuidesInFolder = async (
	connection: IStonlyConnection,
	params: Record<string, unknown>
): Promise<IStonlyGuideListResponse> => {
	return request<IStonlyGuideListResponse>(connection, {
		method: "GET",
		path: "/folder/guide",
		params,
		context: `listing guides in Stonly folder '${params.folderId}' (page ${params.page})`
	});
};

export const exportGuide = async (
	connection: IStonlyConnection,
	params: Record<string, unknown>
): Promise<IStonlyExportedStep[]> => {
	return request<IStonlyExportedStep[]>(connection, {
		method: "GET",
		path: "/guide/export",
		params,
		context: `exporting Stonly guide '${params.contentId}'`
	});
};
