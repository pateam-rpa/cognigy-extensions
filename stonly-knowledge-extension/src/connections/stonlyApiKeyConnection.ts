import { IConnectionSchema } from "@cognigy/extension-tools";

export const stonlyApiKeyConnection: IConnectionSchema = {
	type: "stonly-api-key",
	label: "Stonly Knowledge API Key",
	fields: [
		{
			fieldName: "apiKey"
		},
		{
			fieldName: "region"
		}
	]
};
