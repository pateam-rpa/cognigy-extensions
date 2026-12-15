import { optionalText } from "../../lib/validation";
import { hasIncidentIdentity, isRecord } from "./shared";

// Incident API 4.2.10 only documents server-side field selection on list requests.
const INCIDENT_FIELDS = new Set([
	"id", "status", "number", "request", "requests", "action", "attachments", "caller", "callerBranch", "callerLocation",
	"branchExtraFieldA", "branchExtraFieldB", "briefDescription", "externalNumber", "category", "subcategory", "callType",
	"entryType", "object", "asset", "branch", "location", "impact", "urgency", "priority", "duration", "actualDuration",
	"targetDate", "sla", "responseDate", "onHold", "onHoldDate", "onHoldDuration", "feedbackMessage", "feedbackRating",
	"operator", "operatorGroup", "supplier", "processingStatus", "completed", "completedDate", "closed", "closedDate",
	"closureCode", "timeSpent", "timeSpentFirstLine", "timeSpentSecondLine", "timeSpentPartial", "timeSpentLinkedPartials",
	"timeSpentSecondLineAndPartials", "itemCosts", "objectCosts", "costs", "escalationStatus", "escalationReason",
	"escalationOperator", "callDate", "creator", "creationDate", "modifier", "modificationDate", "archivingReason",
	"majorCall", "majorCallObject", "publishToSsd", "monitored", "responded", "expectedTimeSpent", "mainIncident",
	"partialIncidents", "optionalFields1", "optionalFields2", "externalLinks", "bookmarked"
]);

// A null selection retains the whole field. Nested paths are allowed on Search.
type Selection = Map<string, Selection | null>;

export const incidentProjection = (fields?: string, nested = false): Selection | undefined => {
	const text = optionalText(fields);
	if (!text) {
		return undefined;
	}

	const selection: Selection = new Map();
	for (const field of text.split(",")) {
		const path = field.trim().split(".");
		if (!INCIDENT_FIELDS.has(path[0]) || path.length > (nested ? 8 : 1) ||
			path.some(key => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || key === "constructor" || key === "prototype")) {
			throw new Error("Fields must contain comma-separated TOPdesk incident field names.");
		}
		let current = selection;
		for (const [index, key] of path.entries()) {
			const existing = current.get(key);
			if (existing === null) {
				break;
			}
			if (index === path.length - 1) {
				current.set(key, null);
			} else {
				const next = existing || new Map();
				current.set(key, next);
				current = next;
			}
		}
	}
	return selection;
};

const selectValue = (value: unknown, selection: Selection | null): unknown => {
	if (selection === null || value === null) {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map(item => selectValue(item, selection));
	}
	if (!isRecord(value)) {
		throw new Error("Invalid nested field in TOPdesk incident.");
	}
	const selected: Record<string, unknown> = {};
	for (const [key, children] of selection) {
		if (Object.prototype.hasOwnProperty.call(value, key)) {
			selected[key] = selectValue(value[key], children);
		}
	}
	if (!Object.keys(selected).length) {
		throw new Error("TOPdesk did not return any of the requested fields.");
	}
	return selected;
};

export const projectIncident = (incident: Record<string, unknown>, fields?: Selection): Record<string, unknown> => {
	const selected = fields ? selectValue(incident, fields) as Record<string, unknown> : incident;
	if ((!fields || "id" in selected || "number" in selected) && !hasIncidentIdentity(selected)) {
		throw new Error("Expected an incident with a valid ID or number from TOPdesk.");
	}
	return selected;
};
