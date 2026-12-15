import { selectField, textField } from "../../lib/nodeFields";
import { optionalText } from "../../lib/validation";

export const BRIEF_DESCRIPTION_MAX = 80;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const classificationField = (key: string, label: string) =>
	textField(key, label, "Optional. Name as shown in TOPdesk, or its ID.");

export const nameRef = (value: unknown): { name: string } | { id: string } | undefined => {
	const text = optionalText(value);
	if (!text) {
		return undefined;
	}
	return UUID_PATTERN.test(text) ? { id: text } : { name: text };
};

export const identifierTypeField = selectField("identifierType", "Identify Incident By", "number", [
	{ label: "Incident number", value: "number" },
	{ label: "Incident ID", value: "id" }
]);

export const identifierField = textField(
	"identifier",
	"Incident Number or ID",
	"For example I 2411 012, or the incident UUID.",
	true
);

export const timeoutField = textField("timeoutMs", "Timeout (ms)", "Per request, 1000 to 15000.", false, "8000");

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

export const isNonemptyString = (value: unknown): value is string =>
	typeof value === "string" && value.trim().length > 0;

// A confirmed incident must keep a usable identifier even when compacted to a write receipt.
export const hasIncidentIdentity = (value: unknown): value is Record<string, unknown> => {
	if (!isRecord(value)) {
		return false;
	}
	const keys = ["id", "number"].filter(key => Object.prototype.hasOwnProperty.call(value, key));
	return keys.length > 0 && keys.every(key => {
		const item = value[key];
		return isNonemptyString(item) && item.length <= 256;
	});
};

export const requireIncident = (value: unknown, status: number, allowCreated = false): Record<string, unknown> => {
	if ((status !== 200 && !(allowCreated && status === 201)) || !hasIncidentIdentity(value)) {
		throw new Error("Expected an incident with an ID or number from TOPdesk.");
	}
	return value;
};

/** Lists come back as an array (200/206) or with no content (204). */
export const asList = (value: unknown, status = 200): Record<string, unknown>[] => {
	if (status === 204 && value == null) {
		return [];
	}
	if ((status !== 200 && status !== 206) || !Array.isArray(value) ||
		(status === 206 && !value.length) || !value.every(item => isRecord(item) && Object.keys(item).length > 0)) {
		throw new Error("Invalid TOPdesk list response.");
	}
	return value;
};
