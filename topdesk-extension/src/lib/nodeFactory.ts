import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, TOPDESK_COLOR } from "./nodeFields";
import { storageFields, storageSection, storeResult } from "./storage";
import { IStorageConfig, ITopdeskConnection } from "./types";
import { ITopdeskRequestOptions, serializeTopdeskError, topdeskRequest } from "./topdeskClient";

export interface ITopdeskNodeConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	[key: string]: unknown;
}

interface ITopdeskRequestNodeParams extends INodeFunctionBaseParams {
	config: ITopdeskNodeConfig;
}

interface ITopdeskRequestNodeDefinition {
	type: string;
	defaultLabel: string;
	summary: string;
	defaultStorageKey: string;
	fields?: any[];
	sections?: any[];
	form?: any[];
	buildRequest: (config: ITopdeskNodeConfig) => ITopdeskRequestOptions | Promise<ITopdeskRequestOptions>;
	transformResult?: (result: unknown, config: ITopdeskNodeConfig) => unknown;
}

const formFromFields = (fields: any[]): any[] => fields.map((field: any) => ({
	type: "field",
	key: field.key
}));

/** Standard TOPdesk request node: connection field, storage section, structured error storage. */
export const createTopdeskRequestNode = (definition: ITopdeskRequestNodeDefinition): any => {
	const fields = [
		connectionField,
		...(definition.fields || []),
		...storageFields(definition.defaultStorageKey)
	];
	const sections = [
		...(definition.sections || []),
		storageSection
	];
	const form = definition.form || [
		{ type: "field", key: "connection" },
		...formFromFields(definition.fields || []),
		{ type: "section", key: "storage" }
	];

	return createNodeDescriptor({
		type: definition.type,
		defaultLabel: {
			default: definition.defaultLabel
		},
		summary: {
			default: definition.summary
		},
		fields,
		sections,
		form,
		appearance: {
			color: TOPDESK_COLOR
		},
		function: async ({ cognigy, config }: ITopdeskRequestNodeParams) => {
			try {
				const request = await definition.buildRequest(config);
				const result = await topdeskRequest(config.connection, request);

				storeResult(cognigy, config, definition.transformResult ? definition.transformResult(result, config) : result);
			} catch (error) {
				storeResult(cognigy, config, serializeTopdeskError(error));
			}
		}
	});
};
