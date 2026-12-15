import { parseJsonObject } from "../../lib/json";
import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { textField } from "../../lib/nodeFields";
import { requiredText } from "../../lib/validation";

/**
 * Only a path on the connection's own TOPdesk host is allowed, so the request (and its
 * credentials) can never be sent to another host.
 */
export const validateWebhookPath = (value: unknown): string => {
	const path = requiredText(value, "Webhook Path");

	if (!path.startsWith("/") || path.startsWith("//") || /\\|\.\.|%2e|[\s#]|:\/\//i.test(path)) {
		throw new Error("Webhook Path must be a path on the TOPdesk host, for example /services/action-v1/api/webhooks/my-sequence.");
	}

	return path;
};

export const triggerActionSequenceNode = createTopdeskRequestNode({
	type: "triggerActionSequence",
	defaultLabel: "Trigger Action Sequence",
	summary: "Posts a JSON body to a TOPdesk action sequence webhook on the connection's host.",
	defaultStorageKey: "topdesk.actionSequence",
	fields: [
		textField("webhookPath", "Webhook Path", "Path of the action sequence webhook on the TOPdesk host.", true, "/services/action-v1/api/webhooks/"),
		{
			key: "body",
			label: { default: "Body" },
			type: "json",
			defaultValue: "{}",
			description: { default: "JSON object the action sequence expects." }
		},
		textField("timeoutMs", "Timeout (ms)", "Per request, 1000 to 15000.", false, "8000")
	],
	buildRequest: (config: ITopdeskNodeConfig) => ({
		method: "POST",
		path: validateWebhookPath(config.webhookPath),
		data: parseJsonObject(config.body, "Body"),
		timeoutMs: config.timeoutMs
	}),
	transformResult: (result: unknown) => ({ sent: true, response: result })
});
