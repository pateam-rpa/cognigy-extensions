import { parseJsonObject } from "../../lib/json";
import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { textField } from "../../lib/nodeFields";
import { incidentPath, toTopdeskHtml } from "../../lib/topdeskClient";
import { optionalText, requiredText } from "../../lib/validation";
import { BRIEF_DESCRIPTION_MAX, resolveOperatorGroupId } from "./createIncident";
import { identifierField, identifierTypeField, timeoutField } from "./shared";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nameRef = (value: unknown): { name: string } | { id: string } | undefined => {
	const text = optionalText(value);

	if (!text) {
		return undefined;
	}

	return UUID_PATTERN.test(text) ? { id: text } : { name: text };
};

const CLASSIFICATION_KEYS = [
	"callType",
	"category",
	"subcategory",
	"impact",
	"urgency",
	"priority",
	"processingStatus"
];

/** PATCH body with only the fields that were filled in. Raw JSON fields are merged first. */
export const buildIncidentPatch = (config: Record<string, unknown>, operatorGroupId?: string): Record<string, unknown> => {
	const patch: Record<string, unknown> = {
		...parseJsonObject(config.patchFields, "Additional Fields")
	};
	const briefDescription = optionalText(config.briefDescription);

	if (briefDescription) {
		if (briefDescription.length > BRIEF_DESCRIPTION_MAX) {
			throw new Error(`Brief Description is longer than ${BRIEF_DESCRIPTION_MAX} characters (${briefDescription.length}).`);
		}

		patch.briefDescription = briefDescription;
	}

	CLASSIFICATION_KEYS.forEach((key: string) => {
		const ref = nameRef(config[key]);

		if (ref) {
			patch[key] = ref;
		}
	});

	if (operatorGroupId) {
		patch.operatorGroup = { id: operatorGroupId };
	}

	if (optionalText(config.externalNumber)) {
		patch.externalNumber = optionalText(config.externalNumber);
	}

	if (Object.keys(patch).length === 0) {
		throw new Error("Fill in at least one field to update.");
	}

	return patch;
};

/** PATCH body that appends an action or request to the progress trail. */
export const buildProgressEntry = (config: Record<string, unknown>): Record<string, unknown> => {
	const text = requiredText(config.text, "Text");
	const entryType = optionalText(config.entryKind) === "request" ? "request" : "action";
	const body: Record<string, unknown> = {
		[entryType]: toTopdeskHtml(text)
	};

	if (entryType === "action" && config.invisibleForCaller === true) {
		body.actionInvisibleForCaller = true;
	}

	return body;
};

const classificationField = (key: string, label: string) => textField(key, label, "Optional. Name as shown in TOPdesk, or its ID.");

export const updateIncidentNode = createTopdeskRequestNode({
	type: "updateIncident",
	defaultLabel: "Update Incident",
	summary: "Updates fields on a TOPdesk incident. Empty fields are left unchanged.",
	defaultStorageKey: "topdesk.incident",
	fields: [
		identifierTypeField,
		identifierField,
		textField("briefDescription", "Brief Description", `Optional, at most ${BRIEF_DESCRIPTION_MAX} characters.`),
		classificationField("callType", "Call Type"),
		classificationField("category", "Category"),
		classificationField("subcategory", "Subcategory"),
		classificationField("impact", "Impact"),
		classificationField("urgency", "Urgency"),
		classificationField("priority", "Priority"),
		classificationField("processingStatus", "Processing Status"),
		textField("operatorGroup", "Operator Group", "Optional. Operator group name (looked up) or ID."),
		textField("externalNumber", "External Number", "Optional."),
		{
			key: "patchFields",
			label: { default: "Additional Fields" },
			type: "json",
			defaultValue: "{}",
			description: { default: "Optional extra Incident API fields to patch. The fields above take precedence." }
		},
		timeoutField
	],
	sections: [
		{
			key: "changes",
			label: { default: "Changes" },
			defaultCollapsed: false,
			fields: ["briefDescription", "callType", "category", "subcategory", "impact", "urgency", "priority", "processingStatus", "operatorGroup", "externalNumber"]
		},
		{
			key: "advanced",
			label: { default: "Advanced" },
			defaultCollapsed: true,
			fields: ["patchFields", "timeoutMs"]
		}
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "identifierType" },
		{ type: "field", key: "identifier" },
		{ type: "section", key: "changes" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	buildRequest: async (config: ITopdeskNodeConfig) => {
		const path = incidentPath(config.identifierType, config.identifier);
		const operatorGroup = optionalText(config.operatorGroup);
		const operatorGroupId = operatorGroup ? await resolveOperatorGroupId(config.connection, operatorGroup, config.timeoutMs) : undefined;

		return {
			method: "PATCH",
			path,
			data: buildIncidentPatch(config, operatorGroupId),
			timeoutMs: config.timeoutMs
		};
	}
});

export const addIncidentActionNode = createTopdeskRequestNode({
	type: "addIncidentAction",
	defaultLabel: "Add Action to Incident",
	summary: "Adds an action or request to a TOPdesk incident's progress trail.",
	defaultStorageKey: "topdesk.incident",
	fields: [
		identifierTypeField,
		identifierField,
		{
			key: "entryKind",
			label: { default: "Add As" },
			type: "select",
			defaultValue: "action",
			params: {
				options: [
					{ label: "Action (operator entry)", value: "action" },
					{ label: "Request (caller entry)", value: "request" }
				],
				required: true
			}
		},
		{
			key: "text",
			label: { default: "Text" },
			type: "cognigyText",
			description: { default: "Line breaks are kept." },
			params: { required: true }
		},
		{
			key: "invisibleForCaller",
			label: { default: "Invisible For Caller" },
			type: "toggle",
			defaultValue: false,
			condition: { key: "entryKind", value: "action" }
		},
		timeoutField
	],
	buildRequest: (config: ITopdeskNodeConfig) => ({
		method: "PATCH",
		path: incidentPath(config.identifierType, config.identifier),
		data: buildProgressEntry(config),
		timeoutMs: config.timeoutMs
	})
});
