import { textField, selectField } from "../../lib/nodeFields";
import { createStonlyRequestNode } from "../../lib/nodeFactory";
import { buildQueryParams } from "../../lib/query";
import { parseGuideExport } from "../../lib/stonlyClient";
import { optionalInteger, optionalText, requiredText } from "../../lib/validation";

export const exportGuideNode = createStonlyRequestNode({
	type: "exportGuide",
	defaultLabel: "Export Guide",
	summary: "Exports the full step structure and metadata of a Stonly guide.",
	defaultStorageKey: "stonly.export",
	fields: [
		textField("contentId", "Content ID", "Unique guide identifier (referred to as contentId in exports), e.g. ioTkq4uNhy.", true),
		textField("teamId", "Team ID", "ID of the team to manage. Optional if the API key is associated with a single team."),
		textField("language", "Language", "Language version to export using an ISO code, such as en, en-US, de, fr. Set this when Stonly reports \"Language not found\": not every guide has a working default."),
		selectField("version", "Version", "last_published_version", [
			{ label: "Last Published Version", value: "last_published_version" },
			{ label: "Last Saved Version", value: "last_saved_version" },
			{ label: "Last Saved", value: "last_saved" }
		], "Which version of the guide to export."),
		selectField("purpose", "Purpose", "EXPORT", [
			{ label: "Export", value: "EXPORT" },
			{ label: "BPA", value: "BPA" }
		], "Controls which set of step modules to include. 'BPA' additionally includes INPUT and CONTACT_FORM modules.")
	],
	sections: [
		{
			key: "options",
			label: {
				default: "Options"
			},
			defaultCollapsed: false,
			fields: [
				"contentId",
				"language",
				"version",
				"purpose"
			]
		},
		{
			key: "advanced",
			label: {
				default: "Advanced"
			},
			defaultCollapsed: true,
			fields: [
				"teamId"
			]
		}
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "options" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	parseResponse: parseGuideExport,
	buildRequest: (config) => ({
		path: "/guide/export",
		params: buildQueryParams({
			contentId: requiredText(config.contentId, "Content ID"),
			teamId: optionalInteger(config.teamId, "Team ID"),
			language: optionalText(config.language),
			version: optionalText(config.version),
			purpose: optionalText(config.purpose)
		})
	})
});
