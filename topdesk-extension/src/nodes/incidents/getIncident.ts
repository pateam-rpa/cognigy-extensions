import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { storageFields, storageSection, storeResult } from "../../lib/storage";
import { incidentPath, isTopdeskHttpStatus, serializeTopdeskError, topdeskRequest } from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { optionalText } from "../../lib/validation";
import { identifierField, identifierTypeField, timeoutField } from "./shared";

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
		textField("fields", "Fields", "Optional comma-separated list of fields to return, for example number,status,processingStatus,closed."),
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
		const { api } = cognigy;

		try {
			const fields = optionalText(config.fields);
			const result = await topdeskRequest(config.connection, {
				method: "GET",
				path: incidentPath(config.identifierType, config.identifier),
				params: fields ? { fields } : undefined,
				timeoutMs: config.timeoutMs
			});

			setChildNode(api, childConfigs, result ? "onFoundIncident" : "onNotFoundIncident");
			storeResult(cognigy, config, result);
		} catch (error) {
			setChildNode(api, childConfigs, isTopdeskHttpStatus(error, 404) ? "onNotFoundIncident" : "onErrorIncident");
			storeResult(cognigy, config, serializeTopdeskError(error));
		}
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
