import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { fiqlAnd, fiqlBoolean, fiqlEquals, fiqlGreaterOrEqual } from "../../lib/fiql";
import { booleanSelectField, connectionField, lockedMiniNodeConstraints, miniNodeAppearance, selectField, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../lib/storage";
import { createDeadline, serializeTopdeskError, TAS_API, topdeskRequestWithStatus } from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { integerInRange, optionalText } from "../../lib/validation";
import { incidentProjection, projectIncident } from "./projection";
import { asList, timeoutField } from "./shared";

interface ISearchIncidentsConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	callerEmail?: string;
	status?: string;
	closed?: string;
	processingStatus?: string;
	operatorGroup?: string;
	externalNumber?: string;
	createdAfter?: string;
	query?: string;
	sort?: string;
	pageSize?: unknown;
	pageStart?: unknown;
	fields?: string;
	timeoutMs?: unknown;
}

interface ISearchIncidentsParams extends INodeFunctionBaseParams {
	config: ISearchIncidentsConfig;
	childConfigs: any[];
}

/** Builds the FIQL query for GET /tas/api/incidents from the builder fields plus optional raw FIQL. */
export const buildIncidentQuery = (config: Partial<ISearchIncidentsConfig>): string | undefined => {
	const closed = optionalText(config.closed);

	return fiqlAnd([
		optionalText(config.callerEmail) ? fiqlEquals("caller.email", optionalText(config.callerEmail)) : undefined,
		optionalText(config.status) && config.status !== "any" ? fiqlEquals("status", optionalText(config.status)) : undefined,
		closed === "true" || closed === "false" ? fiqlBoolean("closed", closed === "true") : undefined,
		optionalText(config.processingStatus) ? fiqlEquals("processingStatus.name", optionalText(config.processingStatus)) : undefined,
		optionalText(config.operatorGroup) ? fiqlEquals("operatorGroup.name", optionalText(config.operatorGroup)) : undefined,
		optionalText(config.externalNumber) ? fiqlEquals("externalNumber", optionalText(config.externalNumber)) : undefined,
		optionalText(config.createdAfter) ? fiqlGreaterOrEqual("creationDate", optionalText(config.createdAfter)) : undefined,
		optionalText(config.query)
	]);
};

export const searchIncidentsNode = createNodeDescriptor({
	type: "searchIncidents",
	defaultLabel: {
		default: "Search Incidents"
	},
	summary: {
		default: "Searches TOPdesk incidents with filters or a FIQL query."
	},
	fields: [
		connectionField,
		textField("callerEmail", "Caller Email", "Optional. Only incidents of this caller."),
		selectField("status", "Status", "any", [
			{ label: "Any", value: "any" },
			{ label: "First line", value: "firstLine" },
			{ label: "Second line", value: "secondLine" },
			{ label: "Partial", value: "partial" }
		]),
		booleanSelectField("closed", "Closed", "false", "Default false: only open incidents. Choose empty for open and closed."),
		textField("processingStatus", "Processing Status", "Optional processing status name."),
		textField("operatorGroup", "Operator Group", "Optional operator group name."),
		textField("externalNumber", "External Number", "Optional external number."),
		textField("createdAfter", "Created After", "Optional ISO-8601 date-time, for example 2026-01-01T00:00:00Z."),
		textField("query", "Additional FIQL Query", "Optional raw FIQL, combined with the filters above using AND."),
		textField("sort", "Sort", "For example creationDate:desc.", false, "creationDate:desc"),
		textField("pageSize", "Page Size", "1 to 100.", false, "10"),
		textField("pageStart", "Page Start", "Zero-based offset.", false, "0"),
		textField("fields", "Fields", "Optional comma-separated list of fields to return."),
		timeoutField,
		...storageFields("topdesk.incidents")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: ["callerEmail", "status", "closed", "processingStatus", "operatorGroup", "externalNumber", "createdAfter", "query"]
		},
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: true,
			fields: ["sort", "pageSize", "pageStart", "fields", "timeoutMs"]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "filters" },
		{ type: "section", key: "options" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: TOPDESK_COLOR
	},
	dependencies: {
		children: [
			"onFoundIncidents",
			"onNotFoundIncidents",
			"onErrorIncidents"
		]
	},
	function: async ({ cognigy, config, childConfigs }: ISearchIncidentsParams) => {
		validateStorage(cognigy, config);
		let branch: string;
		let result: unknown;

		try {
			const query = buildIncidentQuery(config);
			const fields = optionalText(config.fields);
			const projection = incidentProjection(fields, true);
			const response = await topdeskRequestWithStatus<unknown>(config.connection, {
				method: "GET",
				path: `${TAS_API}/incidents`,
				deadline: createDeadline(),
				params: {
					query,
					...(optionalText(config.status) === "partial" ? { all: true } : {}),
					sort: optionalText(config.sort),
					pageSize: integerInRange(config.pageSize, "Page Size", 10, 1, 100),
					pageStart: integerInRange(config.pageStart, "Page Start", 0, 0, 100000),
					fields
				},
				timeoutMs: config.timeoutMs
			});
			const incidents = asList(response.data, response.status).map(item => projectIncident(item, projection));

			result = prepareResult({
				incidents,
				count: incidents.length,
				hasMore: response.status === 206,
				query: query || null
			});
			branch = incidents.length > 0 ? "onFoundIncidents" : "onNotFoundIncidents";
		} catch (error) {
			branch = "onErrorIncidents";
			result = prepareResult(serializeTopdeskError(error));
		}
		setChildNode(cognigy.api, childConfigs, branch);
		storeResult(cognigy, config, result);
	}
});

export const onFoundIncidents = createNodeDescriptor({
	type: "onFoundIncidents",
	parentType: "searchIncidents",
	defaultLabel: {
		default: "On Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onNotFoundIncidents = createNodeDescriptor({
	type: "onNotFoundIncidents",
	parentType: "searchIncidents",
	defaultLabel: {
		default: "On Not Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onErrorIncidents = createNodeDescriptor({
	type: "onErrorIncidents",
	parentType: "searchIncidents",
	defaultLabel: {
		default: "On Error"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
