import axios, { AxiosRequestConfig, Method } from "axios";
import { INormalizedTopdeskConnection, ITopdeskConnection } from "./types";
import { integerInRange, optionalText, requiredText } from "./validation";

/**
 * Shared TOPdesk HTTP client.
 *
 * - Incident Management API: https://<host>/tas/api
 * - Knowledge Base API:      https://<host>/services/knowledge-base-v1
 * - Auth: Basic auth with the TOPdesk login name and an application token.
 *
 * Paths passed to topdeskRequest are absolute from the host origin, for example
 * "/tas/api/incidents" or "/services/knowledge-base-v1/knowledgeItems".
 */

export const TAS_API = "/tas/api";
export const KNOWLEDGE_API = "/services/knowledge-base-v1";

const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 15000;
const NO_CACHE_HEADERS: Record<string, string> = {
	"Cache-Control": "no-cache, no-store, max-age=0",
	Pragma: "no-cache",
	Expires: "0"
};
const NODE_BUDGET_MS = 18000;

/** One absolute deadline per workflow node, shared by lookups, downloads and writes. */
export const createDeadline = (): number => Date.now() + NODE_BUDGET_MS;

export const requestBudget = (deadline: number, timeoutMs: number): { timeout: number; signal: AbortSignal } => {
	const timeout = Math.min(timeoutMs, deadline - Date.now());
	if (!Number.isSafeInteger(timeout) || timeout < MIN_REQUEST_TIMEOUT_MS) {
		throw new Error("Insufficient time remaining for another TOPdesk request.");
	}
	return { timeout, signal: AbortSignal.timeout(timeout) };
};

export interface ITopdeskRequestOptions {
	method: Method;
	path: string;
	params?: Record<string, unknown>;
	data?: unknown;
	headers?: Record<string, string>;
	responseType?: AxiosRequestConfig["responseType"];
	timeoutMs?: unknown;
	deadline?: number;
	onDispatch?: () => void;
}

export interface ITopdeskResponse<T> {
	status: number;
	data: T;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return !!value && typeof value === "object" && !Array.isArray(value);
};

const stringField = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;

const ensureLeadingSlash = (value: string): string => value.startsWith("/") ? value : `/${value}`;

/**
 * Accepts "yourcompany.topdesk.net", "https://yourcompany.topdesk.net/" or a URL with a path,
 * and returns the origin. Local tests use mocked HTTPS destinations.
 */
export const normalizeBaseUrl = (host: unknown): string => {
	const raw = requiredText(host, "TOPdesk Host");
	const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
	let url: URL;

	try {
		url = new URL(withScheme);
	} catch (_error) {
		throw new Error("TOPdesk Host must be a valid host name, for example yourcompany.topdesk.net.");
	}

	if (url.protocol !== "https:" || url.username || url.password || (/^[a-z][a-z\d+.-]*:\/\//i.test(raw) && !/^https:\/\//i.test(raw))) {
		throw new Error("TOPdesk Host must use https.");
	}

	return url.origin;
};

export const normalizeConnection = (connection: ITopdeskConnection): INormalizedTopdeskConnection => ({
	baseUrl: normalizeBaseUrl(connection && connection.host),
	username: requiredText(connection && connection.username, "TOPdesk Login Name"),
	applicationToken: requiredText(connection && connection.applicationToken, "TOPdesk Application Token"),
	requestTimeoutMs: integerInRange(
		connection && connection.requestTimeoutMs,
		"Request Timeout",
		DEFAULT_REQUEST_TIMEOUT_MS,
		MIN_REQUEST_TIMEOUT_MS,
		MAX_REQUEST_TIMEOUT_MS
	)
});

export const resolveTimeout = (value: unknown, fallback: number): number => {
	return integerInRange(
		value === "" || value == null ? undefined : value,
		"Timeout (ms)",
		fallback,
		MIN_REQUEST_TIMEOUT_MS,
		MAX_REQUEST_TIMEOUT_MS
	);
};

export const authorizationHeader = (connection: INormalizedTopdeskConnection): string => {
	const token = Buffer.from(`${connection.username}:${connection.applicationToken}`, "utf8").toString("base64");
	return `Basic ${token}`;
};

/** Full request; returns the HTTP status with the body (204 bodies become null). */
export const topdeskRequestWithStatus = async <T>(
	connection: ITopdeskConnection,
	options: ITopdeskRequestOptions
): Promise<ITopdeskResponse<T>> => {
	const normalizedConnection = normalizeConnection(connection);
	const customHeaders = options.headers || {};
	const hasContentType = Object.keys(customHeaders).some((key: string) => key.toLowerCase() === "content-type");
	const isGet = String(options.method).toUpperCase() === "GET";
	const headers: Record<string, string> = {
		Accept: "application/json",
		Authorization: authorizationHeader(normalizedConnection),
		...(isGet ? NO_CACHE_HEADERS : {}),
		...customHeaders
	};

	if (!hasContentType && options.data !== undefined) {
		headers["Content-Type"] = "application/json";
	}

	const budget = requestBudget(options.deadline ?? createDeadline(), resolveTimeout(options.timeoutMs, normalizedConnection.requestTimeoutMs));
	options.onDispatch?.();
	const response = await axios({
		method: options.method,
		url: `${normalizedConnection.baseUrl}${ensureLeadingSlash(options.path)}`,
		// Isolate each tenant from any ambient Axios defaults. Preserve the standard
		// serializers for JSON bodies and multipart attachments after resetting headers.
		auth: null,
		params: null,
		transformRequest: [
			function (data, outbound) {
				outbound.clear();
				outbound.set(headers);
				this.params = options.params;
				return data;
			},
			...[].concat(axios.defaults.transformRequest)
		],
		data: options.data,
		responseType: options.responseType,
		maxContentLength: options.path.startsWith(KNOWLEDGE_API + "/") ? 32 * 1024 * 1024 : 8 * 1024 * 1024,
		maxRedirects: 0,
		timeout: budget.timeout,
		signal: budget.signal
	});

	return {
		status: response.status,
		data: (response.status === 204 || response.data === "" ? null : response.data) as T
	};
};

/** Returns only the response body (204 bodies become null). */
export const topdeskRequest = async <T>(
	connection: ITopdeskConnection,
	options: ITopdeskRequestOptions
): Promise<T> => {
	const response = await topdeskRequestWithStatus<T>(connection, options);
	return response.data;
};

/** TOPdesk errors are usually [{ "message": "..." }] or { "message": "..." }. */
export const topdeskErrorText = (body: unknown): string | undefined => {
	if (body == null || body === "") {
		return undefined;
	}

	if (typeof body === "string") {
		// A gateway or proxy can return arbitrary content instead of a TOPdesk error.
		return undefined;
	}

	if (Array.isArray(body)) {
		const parts = body.slice(0, 10)
			.map((item: unknown) => isRecord(item) ? stringField(item.message) || stringField(item.errorCode) : undefined)
			.filter(Boolean).map(part => part.slice(0, 500));
		return parts.length ? parts.join("; ").slice(0, 500) : undefined;
	}

	if (isRecord(body)) {
		return (stringField(body.message) || stringField(body.error))?.slice(0, 500);
	}

	return undefined;
};

// Persist only bounded, human-readable fields. Never copy raw HTTP bodies, headers or URLs.
const safeMessage = (value: string): string => {
	if (/<(?:!doctype|html|head|body|form)\b/i.test(value)) {
		return "Unexpected HTML response from upstream service.";
	}
	return value.slice(0, 500)
		.replace(/https?:\/\/\S+/gi, "[URL]")
		.replace(/\b(?:basic|bearer)\s+\S+/gi, "[redacted]")
		.replace(/\b(?:authorization|cookie|applicationToken|access[_-]?token|refresh[_-]?token|token|password|secret|api[-_]?key)\b["']?\s*[:=][\s\S]*/gi, "[redacted]");
};

export const serializeTopdeskError = (error: any): { error: Record<string, unknown> } => {
	const response = error && error.response;
	const data = response && response.data;
	const thrownMessage = stringField(error && error.message) || stringField(error);
	const timedOut = error && ["ECONNABORTED", "ETIMEDOUT", "ERR_CANCELED"].includes(error.code);
	const errorBody: Record<string, unknown> = {
		message: safeMessage(topdeskErrorText(data) || (timedOut ? "TOPdesk request timed out." : undefined) || thrownMessage || "TOPdesk request failed.")
	};

	if (response && Number.isInteger(response.status)) {
		errorBody.status = response.status;
	}

	const firstItem = Array.isArray(data) && isRecord(data[0]) ? data[0] : isRecord(data) ? data : undefined;

	if (firstItem && typeof firstItem.errorCode === "string" && firstItem.errorCode) {
		errorBody.errorCode = safeMessage(firstItem.errorCode).slice(0, 100);
	}

	return {
		error: errorBody
	};
};

export const isTopdeskHttpStatus = (error: any, status: number): boolean => {
	return !!(error && error.response && error.response.status === status);
};

/** Escapes HTML and turns line breaks into <br> (TOPdesk request/action fields accept a few tags). */
export const toTopdeskHtml = (text: unknown): string => {
	return String(text == null ? "" : text)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\r?\n/g, "<br>");
};

/** Path segment for an incident addressed by number ("I 2411 012") or by id (UUID). */
export const incidentPath = (identifierType: unknown, identifier: unknown): string => {
	const value = requiredText(identifier, "Incident Number or ID");
	if (value === "." || value === ".." || /[\u0000-\u001f]/.test(value)) {
		throw new Error("Invalid incident number or ID.");
	}
	const type = optionalText(identifierType) === "id" ? "id" : "number";

	return `${TAS_API}/incidents/${type}/${encodeURIComponent(value)}`;
};
