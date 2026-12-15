import { IStorageConfig } from "./types";

export const storageFields = (defaultKey: string): any[] => [
	{
		key: "storeLocation",
		type: "select",
		label: {
			default: "Where to store the result"
		},
		defaultValue: "input",
		params: {
			options: [
				{
					label: "Input",
					value: "input"
				},
				{
					label: "Context",
					value: "context"
				}
			],
			required: true
		}
	},
	{
		key: "inputKey",
		type: "cognigyText",
		label: {
			default: "Input Key to store Result"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "input"
		}
	},
	{
		key: "contextKey",
		type: "cognigyText",
		label: {
			default: "Context Key to store Result"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "context"
		}
	}
];

export const storageSection = {
	key: "storage",
	label: {
		default: "Storage Option"
	},
	defaultCollapsed: true,
	fields: [
		"storeLocation",
		"inputKey",
		"contextKey"
	]
};

export const storeResult = (api: any, config: IStorageConfig, value: unknown): void => {
	if (config.storeLocation === "context") {
		api.addToContext(config.contextKey || config.inputKey || "stonly", value, "simple");
		return;
	}

	api.addToInput(config.inputKey || config.contextKey || "stonly", value);
};
