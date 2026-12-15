import { IConnectionSchema } from "@cognigy/extension-tools";

export const topdeskConnection: IConnectionSchema = {
	type: "topdesk-basic",
	label: "TOPdesk Application Token",
	fields: [
		{
			fieldName: "host"
		},
		{
			fieldName: "username"
		},
		{
			fieldName: "applicationToken"
		},
		{
			fieldName: "allowedDownloadOrigins"
		},
		{
			fieldName: "allowedWebhookPaths"
		}
	]
};
