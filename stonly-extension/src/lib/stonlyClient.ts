import axios from "axios";
import {
	INormalizedStonlyConnection,
	IStonlyConnection,
	IStonlyExportedStep,
	IStonlyGuideItem,
	IStonlyGuideListResponse
} from "./types";
import { integerInRange, optionalText, requiredText } from "./validation";

/**
 * Shared Stonly Public API client (https://public.stonly.com/api/v3/meta/spec).
 *
 * Auth: Basic auth. Stonly ignores the username; the password is the private API key.
 * The key is only ever sent to the two region hosts below.
 */

const DEFAULT_REGION = "eu";
const REGION_BASE_URLS = new Map([
	["eu", "https://public.stonly.com/api/v3"],
	["us", "https://public.us.stonly.com/api/v3"]
]);
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 15000;
// Stonly's web server answers an oversized header with a bare HTML 400 that never mentions the key.
const MAX_API_KEY_CHARACTERS = 4096;
const NODE_BUDGET_MS = 18000;
const WORKFLOW_MAX_BYTES = 8 * 1024 * 1024;
const KNOWLEDGE_MAX_BYTES = 32 * 1024 * 1024;

/** This extension only reads from Stonly. */
export interface IStonlyRequestOptions {
	path: string;
	params?: Record<string, unknown>;
	deadline?: number;
	maxContentLength?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return !!value && typeof value === "object" && !Array.isArray(value);
};

const stringField = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;

/** One absolute deadline per workflow node. */
export const createDeadline = (): number => Date.now() + NODE_BUDGET_MS;

export const requestBudget = (deadline: number, timeoutMs: number): { timeout: number; signal: AbortSignal } => {
	const timeout = Math.min(timeoutMs, deadline - Date.now());
	if (!Number.isSafeInteger(timeout) || timeout < MIN_REQUEST_TIMEOUT_MS) {
		throw new Error("Insufficient time remaining for another Stonly request.");
	}
	return { timeout, signal: AbortSignal.timeout(timeout) };
};

export const normalizeRegion = (value: unknown): string => {
	const region = (optionalText(value) || DEFAULT_REGION).toLowerCase();

	if (!REGION_BASE_URLS.has(region)) {
		throw new Error(`Stonly Region must be one of: ${[...REGION_BASE_URLS.keys()].join(", ")}.`);
	}

	return region;
};

export const getStonlyBaseUrl = (region?: unknown): string => REGION_BASE_URLS.get(normalizeRegion(region)) as string;

export const normalizeConnection = (connection: IStonlyConnection): INormalizedStonlyConnection => {
	const region = normalizeRegion(connection?.region);
	const apiKey = requiredText(connection?.apiKey, "Stonly API Key");

	if (apiKey.length > MAX_API_KEY_CHARACTERS) {
		throw new Error(`The API key in the selected Stonly connection is too long (${apiKey.length} characters). Enter only the key itself.`);
	}

	return {
		apiKey,
		region,
		baseUrl: getStonlyBaseUrl(region),
		requestTimeoutMs: integerInRange(
			connection?.requestTimeoutMs,
			"Request Timeout",
			DEFAULT_REQUEST_TIMEOUT_MS,
			MIN_REQUEST_TIMEOUT_MS,
			MAX_REQUEST_TIMEOUT_MS
		)
	};
};

/** Sends a GET request and returns the body of a 200 response. */
export const stonlyRequest = async (
	connection: IStonlyConnection,
	options: IStonlyRequestOptions
): Promise<unknown> => {
	const { apiKey, baseUrl, requestTimeoutMs } = normalizeConnection(connection);
	const headers: Record<string, string> = {
		Accept: "application/json",
		Authorization: `Basic ${Buffer.from(`cognigy:${apiKey}`, "utf8").toString("base64")}`,
		"Cache-Control": "no-cache, no-store, max-age=0",
		Pragma: "no-cache",
		Expires: "0"
	};
	const budget = requestBudget(options.deadline ?? createDeadline(), requestTimeoutMs);
	const response = await axios({
		method: "GET",
		url: `${baseUrl}${options.path}`,
		// Isolate each tenant from any ambient Axios defaults.
		auth: null,
		params: null,
		transformRequest: [
			function (data, outbound) {
				outbound.clear();
				outbound.set(headers);
				this.params = options.params;
				return data;
			}
		],
		maxContentLength: options.maxContentLength ?? WORKFLOW_MAX_BYTES,
		maxRedirects: 0,
		timeout: budget.timeout,
		signal: budget.signal
	});

	if (response.status !== 200) {
		throw new Error(`Unexpected Stonly response status ${response.status}.`);
	}
	return response.data;
};

const isStringArray = (value: unknown): boolean => {
	return value == null || (Array.isArray(value) && value.every(item => typeof item === "string"));
};

const isOptionalString = (value: unknown): boolean => value == null || typeof value === "string";

const isGuideItem = (value: unknown): value is IStonlyGuideItem => {
	return isRecord(value) &&
		typeof value.entityId === "string" && !!value.entityId && value.entityId.trim() === value.entityId &&
		isOptionalString(value.entityName) &&
		isStringArray(value.entityLanguages) &&
		(value.entityFolder == null || (isRecord(value.entityFolder) && isOptionalString(value.entityFolder.name)));
};

/** A sign-in page or an error object must never pass for an empty folder. */
export const parseGuideList = (data: unknown): IStonlyGuideListResponse => {
	if (!isRecord(data) || !Array.isArray(data.items) || typeof data.existsNext !== "boolean" || !data.items.every(isGuideItem)) {
		throw new Error("Invalid Stonly guide list response.");
	}
	return data as unknown as IStonlyGuideListResponse;
};

const isExportedStep = (value: unknown): value is IStonlyExportedStep => {
	return isRecord(value) &&
		Number.isSafeInteger(value.id) &&
		typeof value.type === "string" &&
		isOptionalString(value.title) &&
		(value.type !== "regular" || isOptionalString(value.content)) &&
		isStringArray(value.tags) &&
		(value.nextSteps == null || (Array.isArray(value.nextSteps) && value.nextSteps.every(isRecord)));
};

export const parseGuideExport = (data: unknown): IStonlyExportedStep[] => {
	if (!Array.isArray(data) || !data.every(isExportedStep)) {
		throw new Error("Invalid Stonly guide export response.");
	}
	return data;
};

export const listGuidesInFolder = async (
	connection: IStonlyConnection,
	params: Record<string, unknown>
): Promise<IStonlyGuideListResponse> => parseGuideList(await stonlyRequest(connection, {
	path: "/folder/guide",
	params,
	maxContentLength: KNOWLEDGE_MAX_BYTES
}));

export const exportGuide = async (
	connection: IStonlyConnection,
	params: Record<string, unknown>
): Promise<IStonlyExportedStep[]> => parseGuideExport(await stonlyRequest(connection, {
	path: "/guide/export",
	params,
	maxContentLength: KNOWLEDGE_MAX_BYTES
}));

// Persist only bounded, human-readable fields. Never copy raw HTTP bodies, headers or URLs.
const safeMessage = (value: string): string => {
	if (/<(?:!doctype|html|head|body|form)\b/i.test(value)) {
		return "Unexpected HTML response from upstream service.";
	}
	return value.slice(0, 500)
		.replace(/https?:\/\/\S+/gi, "[URL]")
		.replace(/\b(?:basic|bearer)\s+\S+/gi, "[redacted]")
		.replace(/\b(?:authorization|cookie|access[_-]?token|refresh[_-]?token|token|password|secret|api[-_]?key)\b["']?\s*[:=][\s\S]*/gi, "[redacted]");
};

const REASON_FIELDS = ["message", "error", "errors", "detail", "details", "reason", "description"];

/** Stonly does not always use its documented `message` string. Reads known fields only, never the whole body. */
const upstreamReason = (value: unknown, depth = 0): string | undefined => {
	if (typeof value === "string") {
		const text = value.trim();
		if (text.startsWith("<")) {
			// Only the title of an HTML error page is useful; the rest may be anything.
			const title = /<title>([^<]{1,200})<\/title>/i.exec(text)?.[1].trim();
			return title ? safeMessage(title) : undefined;
		}
		return text ? safeMessage(text) : undefined;
	}
	if (depth > 3) {
		return undefined;
	}
	const parts = Array.isArray(value)
		? value.slice(0, 5).map(item => upstreamReason(item, depth + 1))
		: isRecord(value) ? REASON_FIELDS.map(field => upstreamReason(value[field], depth + 1)) : [];

	return [...new Set(parts.filter(Boolean))].join("; ") || undefined;
};

export const serializeStonlyError = (error: any): { error: Record<string, unknown> } => {
	const response = error?.response;
	const upstreamMessage = upstreamReason(response?.data);
	const timedOut = ["ECONNABORTED", "ETIMEDOUT", "ERR_CANCELED"].includes(error?.code);
	const errorBody: Record<string, unknown> = {
		message: safeMessage(
			upstreamMessage ||
			(timedOut ? "Stonly request timed out." : undefined) ||
			stringField(error?.message) ||
			stringField(error) ||
			"Stonly request failed."
		)
	};

	if (Number.isInteger(response?.status)) {
		errorBody.status = response.status;
	}

	return {
		error: errorBody
	};
};
