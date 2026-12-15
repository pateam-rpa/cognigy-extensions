import { createTopdeskRequestNode, ITopdeskNodeConfig } from "../../lib/nodeFactory";
import { selectField, textField } from "../../lib/nodeFields";
import { incidentPath } from "../../lib/topdeskClient";
import { integerInRange, optionalText } from "../../lib/validation";
import { asList, identifierField, identifierTypeField, timeoutField } from "./shared";

const TRAIL_PATHS: Record<string, string> = {
	progresstrail: "progresstrail",
	actions: "actions",
	requests: "requests"
};

export const listProgressTrailNode = createTopdeskRequestNode({
	type: "listProgressTrail",
	defaultLabel: "List Progress Trail",
	summary: "Lists the progress trail, actions or requests of a TOPdesk incident.",
	defaultStorageKey: "topdesk.progressTrail",
	fields: [
		identifierTypeField,
		identifierField,
		selectField("trailType", "Entries", "progresstrail", [
			{ label: "Full progress trail", value: "progresstrail" },
			{ label: "Actions only", value: "actions" },
			{ label: "Requests only", value: "requests" }
		]),
		textField("start", "Start", "Zero-based offset.", false, "0"),
		textField("pageSize", "Page Size", "1 to 100.", false, "10"),
		timeoutField
	],
	buildRequest: (config: ITopdeskNodeConfig) => ({
		method: "GET",
		path: `${incidentPath(config.identifierType, config.identifier)}/${TRAIL_PATHS[optionalText(config.trailType) || "progresstrail"] || "progresstrail"}`,
		params: {
			start: integerInRange(config.start, "Start", 0, 0, 100000),
			page_size: integerInRange(config.pageSize, "Page Size", 10, 1, 100),
			inlineimages: false
		},
		timeoutMs: config.timeoutMs
	}),
	transformResult: (result, _config, status) => {
		const entries = asList(result, status);
		return { entries, count: entries.length, hasMore: status === 206 };
	}
});
