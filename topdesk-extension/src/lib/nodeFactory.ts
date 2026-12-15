import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, TOPDESK_COLOR } from "./nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "./storage";
import { IStorageConfig, ITopdeskConnection } from "./types";
import { createDeadline, ITopdeskRequestOptions, serializeTopdeskError, topdeskRequestWithStatus } from "./topdeskClient";

export interface ITopdeskNodeConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	deadline: number;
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
	transformResult?: (result: unknown, config: ITopdeskNodeConfig, status: number) => unknown;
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
			validateStorage(cognigy, config);
			const runtime = { ...config, deadline: createDeadline() };
			let value: unknown;
			let writeDispatched = false;
			try {
				const request = await definition.buildRequest(runtime);
				const write = String(request.method).toUpperCase() !== "GET";
				const { data, status } = await topdeskRequestWithStatus(config.connection, {
					...request,
					deadline: runtime.deadline,
					onDispatch: () => { writeDispatched = write; }
				});
				const result = definition.transformResult ? definition.transformResult(data, runtime, status) : data;
				value = prepareResult(result, write, status);
			} catch (error) {
				const failure = serializeTopdeskError(error);
				const status = Number(failure.error.status);
				value = writeDispatched && (!status || status < 400 || status >= 500 || status === 408)
					? { ...failure, unconfirmed: true }
					: failure;
			}
			storeResult(cognigy, config, value);
		}
	});
};
