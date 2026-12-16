import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, STONLY_COLOR } from "./nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "./storage";
import { IStorageConfig, IStonlyConnection } from "./types";
import { createDeadline, IStonlyRequestOptions, serializeStonlyError, stonlyRequest } from "./stonlyClient";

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
	buildRequest: (config: IStonlyNodeConfig) => IStonlyRequestOptions;
	/** Validates the response shape; throws when the body is not the documented result. */
	parseResponse: (data: unknown) => unknown;
}

const formFromFields = (fields: any[]): any[] => fields.map((field: any) => ({
	type: "field",
	key: field.key
}));

/** Standard Stonly request node: connection field, storage section, structured error storage. */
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
			validateStorage(cognigy, config);
			const deadline = createDeadline();
			let value: unknown;

			try {
				const request = definition.buildRequest(config);
				const data = await stonlyRequest(config.connection, { ...request, deadline });

				value = prepareResult(definition.parseResponse(data));
			} catch (error) {
				value = serializeStonlyError(error);
			}

			storeResult(cognigy, config, value);
		}
	});
};
