import axios from "axios";
import FormData from "form-data";
import { approvedDownloadUrl, downloadAgent } from "../../lib/destinations";
import { parseJsonObject } from "../../lib/json";
import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { selectField, textField } from "../../lib/nodeFields";
import { incidentPath, normalizeConnection, requestBudget, resolveTimeout } from "../../lib/topdeskClient";
import { integerInRange, optionalBoolean, optionalText, requiredText } from "../../lib/validation";
import { asList, identifierField, identifierTypeField, isNonemptyString, isRecord, timeoutField } from "../incidents/shared";

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_BASE64_CHARS = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
// Permit MIME line wrapping and a data URL prefix without accepting unbounded whitespace.
const MAX_RAW_CHARS = MAX_BASE64_CHARS + 1024 * 1024;
const TOO_LARGE = "Attachments larger than 20 MiB are not supported.";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const isAttachment = (value: unknown): boolean => isRecord(value) && isNonemptyString(value.id);

const parseHeaderFields = (value: unknown): Record<string, string> => {
	const parsedHeaders = parseJsonObject(value, "File URL Headers");
	const headers: Record<string, string> = Object.create(null);

	Object.keys(parsedHeaders).forEach((key: string) => {
		const headerValue = parsedHeaders[key];

		// Never allow destination, framing, range or proxy overrides on a file download.
		if (!/^(?:authorization|accept|x-[a-z0-9-]+)$/i.test(key) || /^x-(?:forwarded|original|rewrite)-/i.test(key)
			|| typeof headerValue !== "string" || /[^\x20-\x7e]/.test(headerValue)) {
			throw new Error("File URL Headers must use supported header names and single-line string values.");
		}

		const normalized = key.toLowerCase();
		if (Object.prototype.hasOwnProperty.call(headers, normalized)) {
			throw new Error("File URL Headers must not contain duplicate names.");
		}
		headers[normalized] = headerValue;
	});

	return headers;
};

const getUrlFile = async (config: ITopdeskNodeConfig, fileName: string, mimeType: string): Promise<Buffer> => {
	const connection = normalizeConnection(config.connection);
	const headers = parseHeaderFields(config.fileUrlHeaders);
	const origin = Object.keys(headers).length ? requiredText(config.fileUrlHeadersOrigin, "File URL Headers Origin") : undefined;
	const url = approvedDownloadUrl(config.fileUrl, config.connection.allowedDownloadOrigins, origin);
	const budget = requestBudget(config.deadline, resolveTimeout(config.timeoutMs, connection.requestTimeoutMs));

	try {
		const response = await axios.get(url, {
			// A shared Axios instance may have authentication defaults from unrelated requests.
			// Apply only the headers bound to this file origin after Axios merges defaults.
			auth: null,
			params: null,
			transformRequest: (_data, outbound) => {
				outbound.clear();
				outbound.set(headers);
				return undefined;
			},
			httpsAgent: downloadAgent,
			proxy: false,
			maxRedirects: 0,
			responseType: "arraybuffer",
			maxContentLength: MAX_ATTACHMENT_BYTES,
			timeout: budget.timeout,
			signal: budget.signal
		});

		if (response.status !== 200 || !response.data || !response.data.byteLength) {
			throw new Error("Expected a complete file.");
		}

		const htmlType = /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i;
		if (htmlType.test(String(response.headers?.["content-type"])) &&
			!htmlType.test(mimeType) && !/\.x?html?$/i.test(fileName)) {
			throw new Error("Unexpected HTML document.");
		}

		return Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
	} catch (_error) {
		// The provider can return signed URLs or credentials in its error response.
		throw new Error("File download failed. Check the URL, access, size and timeout.");
	}
};

export const decodeBase64File = (value: unknown): Buffer => {
	if (typeof value !== "string" || !value) {
		throw new Error("Base64 Content is required.");
	}
	if (value.length > MAX_RAW_CHARS) {
		throw new Error("Base64 Content exceeds the raw input limit.");
	}

	const base64Content = value.trim().replace(/^data:[^;,]{0,255};base64,/i, "").replace(/\s+/g, "");
	if (base64Content.length > MAX_BASE64_CHARS) {
		throw new Error(TOO_LARGE);
	}

	if (!base64Content || base64Content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Content)) {
		throw new Error("Base64 Content must be valid base64.");
	}

	const padding = base64Content.endsWith("==") ? 2 : base64Content.endsWith("=") ? 1 : 0;
	if (base64Content.length / 4 * 3 - padding > MAX_ATTACHMENT_BYTES) {
		throw new Error(TOO_LARGE);
	}

	// Any unused low bits of the final sextet must be zero. Avoid a full re-encoding.
	const last = BASE64_ALPHABET.indexOf(base64Content[base64Content.length - padding - 1]);
	if ((padding === 2 && last % 16 !== 0) || (padding === 1 && last % 4 !== 0)) {
		throw new Error("Base64 Content must be valid base64.");
	}

	return Buffer.from(base64Content, "base64");
};

export const listIncidentAttachmentsNode = createTopdeskRequestNode({
	type: "listIncidentAttachments",
	defaultLabel: "List Incident Attachments",
	summary: "Lists attachments on a TOPdesk incident.",
	defaultStorageKey: "topdesk.attachments",
	fields: [
		identifierTypeField,
		identifierField,
		textField("start", "Start", "Zero-based offset.", false, "0"),
		textField("pageSize", "Page Size", "1 to 100.", false, "25"),
		timeoutField
	],
	buildRequest: (config: ITopdeskNodeConfig) => ({
		method: "GET",
		path: `${incidentPath(config.identifierType, config.identifier)}/attachments`,
		params: {
			start: integerInRange(config.start, "Start", 0, 0, 100000),
			page_size: integerInRange(config.pageSize, "Page Size", 25, 1, 100)
		},
		timeoutMs: config.timeoutMs
	}),
	transformResult: (result: unknown, _config: ITopdeskNodeConfig, status: number) => {
		const attachments = asList(result, status);
		if (!attachments.every(isAttachment)) {
			throw new Error("TOPdesk returned an invalid attachment list.");
		}
		return { attachments, count: attachments.length, hasMore: status === 206 };
	}
});

export const uploadIncidentAttachmentNode = createTopdeskRequestNode({
	type: "uploadIncidentAttachment",
	defaultLabel: "Upload Incident Attachment",
	summary: "Uploads a file from a URL or base64 content to a TOPdesk incident.",
	defaultStorageKey: "topdesk.attachment",
	fields: [
		identifierTypeField,
		identifierField,
		selectField("sourceType", "File Source", "url", [
			{ label: "URL", value: "url" },
			{ label: "Base64", value: "base64" }
		]),
		textField("fileUrl", "File URL", "HTTPS URL on a download origin approved in the TOPdesk connection.", false, undefined, { key: "sourceType", value: "url" }),
		{
			key: "fileUrlHeadersOrigin",
			label: { default: "File URL Headers Origin" },
			type: "text",
			description: { default: "Required with custom headers. Fixed HTTPS origin, for example https://files.example.org." },
			condition: { key: "sourceType", value: "url" }
		},
		{
			key: "fileUrlHeaders",
			label: { default: "File URL Headers" },
			type: "json",
			defaultValue: "{}",
			description: { default: "Optional Authorization, Accept or X- headers for the fixed origin. Do not enter secrets in a Flow." },
			condition: { key: "sourceType", value: "url" }
		},
		{
			key: "base64Content",
			label: { default: "Base64 Content" },
			type: "cognigyText",
			description: { default: "Base64 file content, optionally as a data URL." },
			condition: { key: "sourceType", value: "base64" }
		},
		textField("fileName", "File Name", "For example screenshot.png.", true),
		textField("mimeType", "MIME Type", "Optional, for example image/png."),
		textField("description", "Description", "Optional description of the file."),
		{
			key: "invisibleForCaller",
			label: { default: "Invisible For Caller" },
			type: "toggle",
			defaultValue: false
		},
		timeoutField
	],
	buildRequest: async (config: ITopdeskNodeConfig) => {
		const path = `${incidentPath(config.identifierType, config.identifier)}/attachments`;
		const fileName = requiredText(config.fileName, "File Name");
		const mimeType = optionalText(config.mimeType) || "application/octet-stream";
		if (config.sourceType !== "url" && config.sourceType !== "base64") {
			throw new Error("File Source must be URL or Base64.");
		}
		if (config.invisibleForCaller != null && typeof config.invisibleForCaller !== "boolean" &&
			(typeof config.invisibleForCaller !== "string" || !config.invisibleForCaller.trim())) {
			throw new Error("Invisible For Caller must be true or false.");
		}
		const invisible = optionalBoolean(config.invisibleForCaller, false);
		if (/[\r\n]/.test(fileName) || /[\r\n]/.test(mimeType)) {
			throw new Error("File Name and MIME Type must be single-line values.");
		}
		const file = config.sourceType === "base64" ? decodeBase64File(config.base64Content) : await getUrlFile(config, fileName, mimeType);

		if (file.length > MAX_ATTACHMENT_BYTES) {
			throw new Error(TOO_LARGE);
		}

		const form = new FormData();

		form.append("file", file, {
			filename: fileName,
			contentType: mimeType
		});
		form.append("invisibleForCaller", String(invisible));

		if (optionalText(config.description)) {
			form.append("description", optionalText(config.description));
		}

		return {
			method: "POST",
			path,
			data: form,
			headers: form.getHeaders(),
			timeoutMs: config.timeoutMs
		};
	},
	transformResult: (result: unknown, _config: ITopdeskNodeConfig, status: number) => {
		if (status !== 200 || !isAttachment(result)) {
			throw new Error("TOPdesk did not confirm the upload. Check the incident before retrying.");
		}
		return result;
	}
});
