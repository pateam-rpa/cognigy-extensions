import { approvedDestinations } from "../../lib/destinations";
import { parseJsonObject } from "../../lib/json";
import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { textField } from "../../lib/nodeFields";
import { requiredText } from "../../lib/validation";

/** A TOPdesk webhook consists of the fixed route and a single URL-safe identifier. */
export const validateWebhookPath = (value: unknown): string => {
	const path = requiredText(value, "Webhook Path");

	if (!/^\/services\/action-v1\/api\/webhooks\/(?!\.{1,2}$)[a-zA-Z0-9._~-]+$/.test(path)) {
		throw new Error("Webhook Path must be a TOPdesk webhook route, for example /services/action-v1/api/webhooks/my-sequence.");
	}

	return path;
};

export const triggerActionSequenceNode = createTopdeskRequestNode({
	type: "triggerActionSequence",
	defaultLabel: "Trigger Action Sequence",
	summary: "Posts a JSON body to a TOPdesk action sequence webhook on the connection's host.",
	defaultStorageKey: "topdesk.actionSequence",
	fields: [
		textField("webhookPath", "Webhook Path", "Exact webhook path approved in the TOPdesk connection.", true, "/services/action-v1/api/webhooks/"),
		{
			key: "body",
			label: { default: "Body" },
			type: "json",
			defaultValue: "{}",
			description: { default: "JSON object the action sequence expects." }
		},
		textField("timeoutMs", "Timeout (ms)", "Per request, 1000 to 15000.", false, "8000")
	],
	buildRequest: (config: ITopdeskNodeConfig) => {
		const path = validateWebhookPath(config.webhookPath);
		if (!approvedDestinations(config.connection.allowedWebhookPaths).includes(path)) {
			throw new Error("Webhook Path is not approved by the TOPdesk connection.");
		}

		return {
			method: "POST",
			path,
			data: parseJsonObject(config.body, "Body"),
			timeoutMs: config.timeoutMs
		};
	},
	transformResult: (result: unknown, _config: ITopdeskNodeConfig, status: number) => {
		if (![200, 202, 204].includes(status) || (result != null && typeof result !== "object")) {
			throw new Error("Unexpected TOPdesk webhook response. Verify the action before retrying.");
		}
		return { sent: true, response: result };
	}
});
