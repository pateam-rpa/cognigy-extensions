import { textField, booleanSelectField, selectField } from "../../lib/nodeFields";
import { createStonlyRequestNode } from "../../lib/nodeFactory";
import { buildQueryParams, optionalBooleanParam } from "../../lib/query";
import { parseGuideList } from "../../lib/stonlyClient";
import { optionalCommaListParam } from "../../lib/json";
import { integerInRange, optionalInteger, optionalText, requiredInteger } from "../../lib/validation";

export const listGuidesInFolderNode = createStonlyRequestNode({
	type: "listGuidesInFolder",
	defaultLabel: "List Guides in Folder",
	summary: "Lists guides residing in a specific Stonly folder.",
	defaultStorageKey: "stonly.guides",
	fields: [
		textField("folderId", "Folder ID", "The unique identifier of the folder.", true),
		textField("page", "Page", "Page number for pagination (0-based index).", true, "0"),
		textField("limit", "Limit", "Number of items to return per page (maximum 100).", true, "25"),
		textField("teamId", "Team ID", "ID of the team to manage. Optional if the API key is associated with a single team."),
		selectField("guideStatus", "Guide Status", "", [
			{ label: "empty", value: "" },
			{ label: "Draft", value: "draft" },
			{ label: "Published", value: "published" }
		], "Filter guides by their publication status."),
		textField("names", "Names", "Comma-separated list (max 5) of strings to filter items where the name contains one of these strings."),
		textField("tags", "Tags", "Comma-separated list (max 5) of tags to filter items that have at least one of these tags."),
		textField("updatedDateFrom", "Updated Date From", "Filter content updated on or after this date (inclusive). Format: YYYY-MM-DD."),
		textField("updatedDateTo", "Updated Date To", "Filter content updated before this date (exclusive). Format: YYYY-MM-DD."),
		textField("publishedDateFrom", "Published Date From", "Filter content published on or after this date (inclusive). Format: YYYY-MM-DD."),
		textField("publishedDateTo", "Published Date To", "Filter content published before this date (exclusive). Format: YYYY-MM-DD."),
		booleanSelectField("recursive", "Recursive", "", "If true, includes items from the specified folder and all its subfolders. If false, returns only direct children.")
	],
	sections: [
		{
			key: "filters",
			label: {
				default: "Filters"
			},
			defaultCollapsed: false,
			fields: [
				"folderId",
				"page",
				"limit",
				"guideStatus",
				"recursive"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"teamId",
				"names",
				"tags",
				"updatedDateFrom",
				"updatedDateTo",
				"publishedDateFrom",
				"publishedDateTo"
			]
		}
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "filters" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	parseResponse: parseGuideList,
	buildRequest: (config) => ({
		path: "/folder/guide",
		params: buildQueryParams({
			folderId: requiredInteger(config.folderId, "Folder ID"),
			page: integerInRange(config.page, "Page", 0, 0, Number.MAX_SAFE_INTEGER),
			limit: integerInRange(config.limit, "Limit", 25, 1, 100),
			teamId: optionalInteger(config.teamId, "Team ID"),
			guideStatus: optionalText(config.guideStatus),
			names: optionalCommaListParam(config.names, 5, "Names"),
			tags: optionalCommaListParam(config.tags, 5, "Tags"),
			updatedDateFrom: optionalText(config.updatedDateFrom),
			updatedDateTo: optionalText(config.updatedDateTo),
			publishedDateFrom: optionalText(config.publishedDateFrom),
			publishedDateTo: optionalText(config.publishedDateTo),
			recursive: optionalBooleanParam(config.recursive)
		})
	})
});
