import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../lib/storage";
import { createDeadline, incidentPath, isTopdeskHttpStatus, serializeTopdeskError, topdeskRequestWithStatus } from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { incidentProjection, projectIncident } from "./projection";
import { identifierField, identifierTypeField, requireIncident, timeoutField } from "./shared";

interface IGetIncidentConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	identifierType: string;
	identifier: string;
	fields?: string;
	timeoutMs?: unknown;
}

interface IGetIncidentParams extends INodeFunctionBaseParams {
	config: IGetIncidentConfig;
	childConfigs: any[];
}

export const getIncidentNode = createNodeDescriptor({
	type: "getIncident",
	defaultLabel: {
		default: "Get Incident"
	},
	summary: {
		default: "Retrieves a TOPdesk incident by number or ID."
	},
	fields: [
		connectionField,
		identifierTypeField,
		identifierField,
		textField("fields", "Fields", "Optional top-level fields to store locally, for example number,status,processingStatus,closed."),
		timeoutField,
		...storageFields("topdesk.incident")
	],
	sections: [
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"fields",
				"timeoutMs"
			]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "identifierType" },
		{ type: "field", key: "identifier" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: TOPDESK_COLOR
	},
	dependencies: {
		children: [
			"onFoundIncident",
			"onNotFoundIncident",
			"onErrorIncident"
		]
	},
	function: async ({ cognigy, config, childConfigs }: IGetIncidentParams) => {
		validateStorage(cognigy, config);
		let branch: string;
		let result: unknown;

		try {
			const fields = incidentProjection(config.fields);
			const response = await topdeskRequestWithStatus(config.connection, {
				method: "GET",
				path: incidentPath(config.identifierType, config.identifier),
				deadline: createDeadline(),
				timeoutMs: config.timeoutMs
			});

			result = prepareResult(projectIncident(requireIncident(response.data, response.status), fields));
			branch = "onFoundIncident";
		} catch (error) {
			branch = isTopdeskHttpStatus(error, 404) ? "onNotFoundIncident" : "onErrorIncident";
			result = prepareResult(serializeTopdeskError(error));
		}
		setChildNode(cognigy.api, childConfigs, branch);
		storeResult(cognigy, config, result);
	}
});

export const onFoundIncident = createNodeDescriptor({
	type: "onFoundIncident",
	parentType: "getIncident",
	defaultLabel: {
		default: "On Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onNotFoundIncident = createNodeDescriptor({
	type: "onNotFoundIncident",
	parentType: "getIncident",
	defaultLabel: {
		default: "On Not Found"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onErrorIncident = createNodeDescriptor({
	type: "onErrorIncident",
	parentType: "getIncident",
	defaultLabel: {
		default: "On Error"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
