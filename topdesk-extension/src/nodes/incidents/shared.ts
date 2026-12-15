import { selectField, textField } from "../../lib/nodeFields";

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

/** Lists come back as an array (200/206) or with no content (204). */
export const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
