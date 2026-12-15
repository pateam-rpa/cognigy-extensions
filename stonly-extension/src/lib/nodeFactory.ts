import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, STONLY_COLOR } from "./nodeFields";
import { storageFields, storageSection, storeResult } from "./storage";
import { IStorageConfig, IStonlyConnection } from "./types";
import { serializeStonlyError, IStonlyRequestOptions, stonlyRequest } from "./stonlyClient";

interface IStonlyNodeConfig extends IStorageConfig {
	connection: IStonlyConnection;
	[key: string]: unknown;
}

interface IStonlyRequestNodeParams extends INodeFunctionBaseParams {
	config: IStonlyNodeConfig;
}

interface IStonlyRequestNodeDefinition {
	type: string;
	defaultLabel: string;
	summary: string;
	defaultStorageKey: string;
	fields?: any[];
	sections?: any[];
	form?: any[];
	buildRequest: (config: IStonlyNodeConfig) => IStonlyRequestOptions | Promise<IStonlyRequestOptions>;
}

const formFromFields = (fields: any[]): any[] => fields.map((field: any) => ({
	type: "field",
	key: field.key
}));

export const createStonlyRequestNode = (definition: IStonlyRequestNodeDefinition): any => {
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
			color: STONLY_COLOR
		},
		function: async ({ cognigy, config }: IStonlyRequestNodeParams) => {
			const { api } = cognigy;

			try {
				const request = await definition.buildRequest(config);
				const result = await stonlyRequest(config.connection, request);

				storeResult(api, config, result);
			} catch (error) {
				storeResult(api, config, serializeStonlyError(error));
			}
		}
	});
};
