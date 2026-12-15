import axios from "axios";
import FormData from "form-data";
import { parseJsonObject } from "../../lib/json";
import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { selectField, textField } from "../../lib/nodeFields";
import { incidentPath, normalizeConnection, resolveTimeout } from "../../lib/topdeskClient";
import { integerInRange, optionalText, requiredText } from "../../lib/validation";
import { asList, identifierField, identifierTypeField, timeoutField } from "../incidents/shared";

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const parseHeaderFields = (value: unknown): Record<string, string> => {
	const parsedHeaders = parseJsonObject(value, "File URL Headers");
	const headers: Record<string, string> = {};

	Object.keys(parsedHeaders).forEach((key: string) => {
		const headerValue = parsedHeaders[key];

		if (headerValue != null) {
			headers[key] = String(headerValue);
		}
	});

	return headers;
};

const requiredHttpUrl = (value: unknown, fieldName: string): string => {
	const rawUrl = requiredText(value, fieldName);
	let parsedUrl: URL;

	try {
		parsedUrl = new URL(rawUrl);
	} catch (_error) {
		throw new Error(`${fieldName} must be a valid URL.`);
	}

	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
		throw new Error(`${fieldName} must use http or https.`);
	}

	return parsedUrl.toString();
};

const getUrlFile = async (config: ITopdeskNodeConfig): Promise<Buffer> => {
	const connection = normalizeConnection(config.connection);
	const response = await axios.get(requiredHttpUrl(config.fileUrl, "File URL"), {
		headers: parseHeaderFields(config.fileUrlHeaders),
		responseType: "arraybuffer",
		maxContentLength: MAX_ATTACHMENT_BYTES,
		timeout: resolveTimeout(config.timeoutMs, connection.requestTimeoutMs)
	});

	return Buffer.from(response.data);
};

export const decodeBase64File = (value: unknown): Buffer => {
	const rawContent = requiredText(value, "Base64 Content");
	const base64Content = rawContent.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");

	if (!base64Content || base64Content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Content)) {
		throw new Error("Base64 Content must be valid base64.");
	}

	const decoded = Buffer.from(base64Content, "base64");

	if (decoded.length === 0 || decoded.toString("base64").replace(/=+$/, "") !== base64Content.replace(/=+$/, "")) {
		throw new Error("Base64 Content must be valid base64.");
	}

	return decoded;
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
	transformResult: (result: unknown) => {
		const attachments = asList(result);
		return { attachments, count: attachments.length };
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
		textField("fileUrl", "File URL", "http or https URL of the file.", false, undefined, { key: "sourceType", value: "url" }),
		{
			key: "fileUrlHeaders",
			label: { default: "File URL Headers" },
			type: "json",
			defaultValue: "{}",
			description: { default: "Optional headers for downloading the file URL." },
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
		const file = config.sourceType === "base64" ? decodeBase64File(config.base64Content) : await getUrlFile(config);

		if (file.length > MAX_ATTACHMENT_BYTES) {
			throw new Error("Attachments larger than 20 MB are not supported.");
		}

		const form = new FormData();

		form.append("file", file, {
			filename: fileName,
			contentType: optionalText(config.mimeType) || "application/octet-stream"
		});
		form.append("invisibleForCaller", config.invisibleForCaller === true ? "true" : "false");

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
	}
});
