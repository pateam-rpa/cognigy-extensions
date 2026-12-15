import { IConnectionSchema } from "@cognigy/extension-tools";

export const stonlyApiKeyConnection: IConnectionSchema = {
	type: "stonly-api-key",
	label: "Stonly API Key",
	fields: [
		{
			fieldName: "apiKey"
		},
		{
			fieldName: "region"
		}
	]
};
