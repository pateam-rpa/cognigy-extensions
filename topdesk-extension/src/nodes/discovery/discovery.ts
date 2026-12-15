import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { booleanSelectField, textField } from "../../lib/nodeFields";
import { TAS_API } from "../../lib/topdeskClient";
import { integerInRange, optionalText } from "../../lib/validation";
import { isNonemptyString, isRecord } from "../incidents/shared";

const timeoutField = textField("timeoutMs", "Timeout (ms)", "Per request, 1000 to 15000.", false, "8000");

/** Lookups come back as an array, or as { results: [...] } from the lookup endpoints. */
export const normalizeLookupResult = (result: unknown, status = 200): { items: Record<string, unknown>[]; count: number } => {
	const items = isRecord(result) ? result.results : result;
	if (status !== 200 || !Array.isArray(items) || !items.every(item => isRecord(item) && isNonemptyString(item.id))) {
		throw new Error("Invalid TOPdesk lookup response.");
	}

	return { items, count: items.length };
};

interface ISimpleLookup {
	type: string;
	label: string;
	path: string;
	storageKey: string;
}

const SIMPLE_LOOKUPS: ISimpleLookup[] = [
	{ type: "listCallTypes", label: "List Call Types", path: "call_types", storageKey: "topdesk.callTypes" },
	{ type: "listEntryTypes", label: "List Entry Types", path: "entry_types", storageKey: "topdesk.entryTypes" },
	{ type: "listCategories", label: "List Categories", path: "categories", storageKey: "topdesk.categories" },
	{ type: "listSubcategories", label: "List Subcategories", path: "subcategories", storageKey: "topdesk.subcategories" },
	{ type: "listImpacts", label: "List Impacts", path: "impacts", storageKey: "topdesk.impacts" },
	{ type: "listUrgencies", label: "List Urgencies", path: "urgencies", storageKey: "topdesk.urgencies" },
	{ type: "listPriorities", label: "List Priorities", path: "priorities", storageKey: "topdesk.priorities" },
	{ type: "listProcessingStatuses", label: "List Processing Statuses", path: "statuses", storageKey: "topdesk.processingStatuses" },
	{ type: "listClosureCodes", label: "List Closure Codes", path: "closure_codes", storageKey: "topdesk.closureCodes" }
];

const simpleLookupNode = (lookup: ISimpleLookup) => createTopdeskRequestNode({
	type: lookup.type,
	defaultLabel: lookup.label,
	summary: `${lookup.label.replace(/^List /, "Lists TOPdesk incident ")}.`,
	defaultStorageKey: lookup.storageKey,
	fields: [
		timeoutField
	],
	buildRequest: (config: ITopdeskNodeConfig) => ({
		method: "GET",
		path: `${TAS_API}/incidents/${lookup.path}`,
		timeoutMs: config.timeoutMs
	}),
	transformResult: (result, _config, status) => normalizeLookupResult(result, status)
});

export const [
	listCallTypesNode,
	listEntryTypesNode,
	listCategoriesNode,
	listSubcategoriesNode,
	listImpactsNode,
	listUrgenciesNode,
	listPrioritiesNode,
	listProcessingStatusesNode,
	listClosureCodesNode
] = SIMPLE_LOOKUPS.map(simpleLookupNode);

interface INamedLookup {
	type: string;
	label: string;
	summary: string;
	path: string;
	storageKey: string;
}

const NAMED_LOOKUPS: INamedLookup[] = [
	{
		type: "lookupOperatorGroups",
		label: "Lookup Operator Groups",
		summary: "Finds TOPdesk operator groups by name.",
		path: "operatorgroups/lookup",
		storageKey: "topdesk.operatorGroups"
	},
	{
		type: "lookupOperators",
		label: "Lookup Operators",
		summary: "Finds TOPdesk operators by name.",
		path: "operators/lookup",
		storageKey: "topdesk.operators"
	},
	{
		type: "lookupCallers",
		label: "Lookup Callers",
		summary: "Finds TOPdesk persons marked as callers, by name prefix.",
		path: "callers/lookup",
		storageKey: "topdesk.callers"
	}
];

const namedLookupNode = (lookup: INamedLookup) => createTopdeskRequestNode({
	type: lookup.type,
	defaultLabel: lookup.label,
	summary: lookup.summary,
	defaultStorageKey: lookup.storageKey,
	fields: [
		textField("name", "Name", "Optional name filter."),
		booleanSelectField("archived", "Archived", "false", "Default false: only active entries. Choose empty for both."),
		textField("top", "Maximum Results", "1 to 1000.", false, "50"),
		timeoutField
	],
	buildRequest: (config: ITopdeskNodeConfig) => {
		const archived = optionalText(config.archived);

		return {
			method: "GET",
			path: `${TAS_API}/incidents/${lookup.path}`,
			params: {
				name: optionalText(config.name),
				archived: archived === "true" ? true : archived === "false" ? false : undefined,
				$top: integerInRange(config.top, "Maximum Results", 50, 1, 1000)
			},
			timeoutMs: config.timeoutMs
		};
	},
	transformResult: (result, _config, status) => normalizeLookupResult(result, status)
});

export const [
	lookupOperatorGroupsNode,
	lookupOperatorsNode,
	lookupCallersNode
] = NAMED_LOOKUPS.map(namedLookupNode);
