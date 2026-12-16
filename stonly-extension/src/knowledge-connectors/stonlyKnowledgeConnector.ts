import { createKnowledgeConnector, IKnowledge } from "@cognigy/extension-tools";

import { resolveGuideLanguage } from "../lib/language";
import { buildStepChunks, IStepChunk } from "../lib/steps";
import { exportGuide, listGuidesInFolder, normalizeRegion, serializeStonlyError } from "../lib/stonlyClient";
import { capJsonArray, hashContent, stripEmoji } from "../lib/text";
import { IStonlyConnection, IStonlyExportedStep, IStonlyGuideItem, StonlyGuideVisibility } from "../lib/types";
import { integerInRange, optionalBoolean, optionalInteger, optionalText, requiredInteger, requiredText } from "../lib/validation";

const DEFAULT_SOURCE_PREFIX = "Stonly";
const ANY_GUIDE_STATUS = "any";
const DEFAULT_MAX_GUIDES = 50;
const MIN_MAX_GUIDES = 1;
const MAX_MAX_GUIDES = 500;
// Cognigy rejects chunks over 2000 characters with a generic error. The limit is not
// documented; it was established from failed production imports. Do not raise it.
const DEFAULT_MAX_CHUNK_CHARACTERS = 2000;
const MIN_CHUNK_CHARACTERS = 500;
const MAX_CHUNK_CHARACTERS = 2000;
// Oversized metadata fails the same way, for example on a step with dozens of choices.
const MAX_METADATA_JSON_LENGTH = 2000;
const LIST_PAGE_SIZE = 100;
const MAX_REPORTED_FAILURES = 20;
const MAX_FAILURE_LENGTH = 1500;
/** Part of every content hash. Increase it when the generated chunks change for the same guide. */
const TRANSFORMATION_VERSION = 1;

interface ICandidateGuide {
	guide: IStonlyGuideItem;
	guideName: string;
	folderName: string;
	visibility: StonlyGuideVisibility;
	resolvedLanguage: string | undefined;
}

interface IListGuidesOptions {
	folderId: number;
	teamId?: number;
	recursive: boolean;
	guideStatus?: string;
	maxGuides: number;
	excludeGuideIds: Set<string>;
}

interface IListGuidesResult {
	guides: IStonlyGuideItem[];
	truncated: boolean;
}

interface IKnowledgeChunk {
	text: string;
	data: Record<string, string | number | boolean>;
}

const fields = [
	{
		key: "connection",
		label: "Stonly Connection",
		type: "connection",
		params: {
			connectionType: "stonly-api-key",
			required: true
		}
	},
	{
		key: "knowledgeSourcePrefix",
		label: "Knowledge Source Prefix",
		type: "text",
		defaultValue: DEFAULT_SOURCE_PREFIX,
		description: "Prefix used for Cognigy Knowledge Source names."
	},
	{
		key: "folderId",
		label: "Folder ID",
		type: "text",
		description: "The Stonly folder ID to import guides from. Add this connector again with a different Folder ID to import another folder (e.g. one internal, one public).",
		params: {
			required: true
		}
	},
	{
		key: "internal",
		label: "Internal Guides",
		type: "toggle",
		defaultValue: true,
		description: "Check if this folder contains internal/agent-facing guides. Uncheck for public/customer-facing guides. Stored as visibility=internal or visibility=public in each chunk's metadata."
	},
	{
		key: "teamId",
		label: "Team ID",
		type: "text",
		description: "ID of the Stonly team to use. Optional if the API key is associated with a single team."
	},
	{
		key: "recursive",
		label: "Include Subfolders",
		type: "toggle",
		defaultValue: true,
		description: "If enabled, imports guides from the folder and all of its subfolders."
	},
	{
		key: "guideStatus",
		label: "Guide Status",
		type: "select",
		defaultValue: "published",
		params: {
			options: [
				{
					label: "Published",
					value: "published"
				},
				{
					label: "Draft",
					value: "draft"
				},
				{
					label: "Any",
					// The Add Knowledge page goes blank when an option has an empty value.
					value: ANY_GUIDE_STATUS
				}
			]
		},
		description: "Filter guides by publication status before import."
	},
	{
		key: "language",
		label: "Language",
		type: "text",
		description: "Language to export, e.g. en, de, fr. Falls back to a matching regional variant (e.g. en to en-GB), or the guide's own first listed language."
	},
	{
		key: "version",
		label: "Guide Version",
		type: "select",
		defaultValue: "last_published_version",
		params: {
			options: [
				{
					label: "Last Published Version",
					value: "last_published_version"
				},
				{
					label: "Last Saved Version",
					value: "last_saved_version"
				},
				{
					label: "Last Saved",
					value: "last_saved"
				}
			]
		},
		description: "Which version of each guide to export."
	},
	{
		key: "maxGuides",
		label: "Maximum Guides",
		type: "number",
		defaultValue: DEFAULT_MAX_GUIDES,
		params: {
			min: MIN_MAX_GUIDES,
			max: MAX_MAX_GUIDES
		},
		description: "Safety cap on the number of guides imported from this folder per run."
	},
	{
		key: "maxChunkCharacters",
		label: "Maximum Chunk Characters",
		type: "number",
		defaultValue: DEFAULT_MAX_CHUNK_CHARACTERS,
		params: {
			min: MIN_CHUNK_CHARACTERS,
			max: MAX_CHUNK_CHARACTERS
		},
		description: "Guides are chunked one step at a time; this only splits a single step's text further if it exceeds this length. Cognigy rejects chunks over 2000 characters."
	},
	{
		key: "excludeGuideIds",
		label: "Exclude Guide IDs",
		type: "chipInput",
		defaultValue: [],
		description: "Stonly Guide IDs (contentId) to skip entirely, e.g. an oversized guide with 100+ steps that would consume disproportionate Knowledge Chunk quota."
	},
	{
		key: "tags",
		label: "Tags",
		type: "chipInput",
		defaultValue: [
			"stonly"
		],
		description: "Tags added to each Knowledge Source."
	}
] as const;

const parseExcludeGuideIds = (value: unknown): Set<string> => {
	const rawIds = Array.isArray(value) ? value : [];
	const ids = new Set<string>();

	for (const id of rawIds) {
		const text = typeof id === "string" ? id.trim() : "";

		if (text) {
			ids.add(text);
		}
	}

	return ids;
};

const uniqueTags = (value: unknown): string[] => {
	const rawTags = Array.isArray(value) ? value : [];
	const tags: string[] = [];
	const seen = new Set<string>();

	for (const tag of [
		"stonly",
		...rawTags
	]) {
		const text = typeof tag === "string" ? tag.trim() : "";
		const key = text.toLowerCase();

		if (text && !seen.has(key)) {
			tags.push(text);
			seen.add(key);
		}
	}

	return tags;
};

/**
 * Identifies the region, team and folder this connector owns. Filters are deliberately left
 * out, so changing one (or the exclusion list) updates the same sources.
 */
export const buildScopeKey = (region: unknown, teamId: number | undefined, folderId: number): string => {
	const digest = hashContent(JSON.stringify([normalizeRegion(region), teamId ?? null, folderId])).slice(0, 16);
	return `stonly:knowledge:v1:${digest}:guide:`;
};

const buildSourceName = (sourcePrefix: string, folderId: number, candidate: ICandidateGuide): string => {
	return `${sourcePrefix} [folder ${folderId}]: ${candidate.folderName}/${candidate.guideName}`;
};

const buildSourceDescription = (candidate: ICandidateGuide): string => {
	const safeName = candidate.guideName
		.replace(/[^A-Za-z0-9]+/g, " ")
		.trim();

	return safeName ? `Stonly guide ${safeName}` : "Stonly guide";
};

const buildMetadata = (
	candidate: ICandidateGuide,
	chunkIndex: number,
	stepChunk: IStepChunk
): Record<string, string | number | boolean> => {
	const metadata: Record<string, string | number | boolean> = {
		chunkIndex,
		contentId: candidate.guide.entityId,
		folderName: candidate.folderName,
		guideName: candidate.guideName,
		source: "stonly",
		stepChunkIndex: stepChunk.stepChunkIndex,
		stepId: stepChunk.stepId,
		stepTitle: stepChunk.stepTitle,
		visibility: candidate.visibility
	};

	if (candidate.guide.entityStatus) {
		metadata.guideStatus = candidate.guide.entityStatus;
	}

	if (stepChunk.stepTags.length > 0) {
		metadata.stepTags = stepChunk.stepTags.join(", ");
	}

	if (candidate.resolvedLanguage) {
		metadata.language = candidate.resolvedLanguage;
	}

	if (stepChunk.outgoingChoices.length > 0) {
		const { json, truncated } = capJsonArray(stepChunk.outgoingChoices, MAX_METADATA_JSON_LENGTH);

		metadata.outgoingChoices = json;

		if (truncated) {
			metadata.outgoingChoicesTruncated = true;
		}
	}

	if (stepChunk.incomingChoices.length > 0) {
		const { json, truncated } = capJsonArray(stepChunk.incomingChoices, MAX_METADATA_JSON_LENGTH);

		metadata.incomingChoices = json;

		if (truncated) {
			metadata.incomingChoicesTruncated = true;
		}
	}

	// Embedded guides (type="embeddedContent") are exported and imported as their
	// own Knowledge Source, typically by another instance of this same connector
	// pointed at a different folder. Rather than inlining their content here,
	// point at them by contentId so a retrieval/answer system can follow the
	// reference.
	if (stepChunk.relatedGuides.length > 0) {
		const { json, truncated } = capJsonArray(stepChunk.relatedGuides, MAX_METADATA_JSON_LENGTH);

		metadata.relatedGuideIds = json;

		if (truncated) {
			metadata.relatedGuideIdsTruncated = true;
		}
	}

	return metadata;
};

/**
 * Reads pages until the list ends or one guide past the cap proves that more exist.
 * Excluded guides are dropped before the cap applies, so they never use up the budget.
 */
export const listAllGuides = async (
	connection: IStonlyConnection,
	options: IListGuidesOptions
): Promise<IListGuidesResult> => {
	const guides: IStonlyGuideItem[] = [];
	const seen = new Set<string>();
	let page = 0;
	let existsNext = true;

	while (existsNext && guides.length <= options.maxGuides) {
		const response = await listGuidesInFolder(connection, {
			folderId: options.folderId,
			guideStatus: options.guideStatus,
			limit: LIST_PAGE_SIZE,
			page,
			recursive: options.recursive,
			teamId: options.teamId
		});

		if (response.items.length > LIST_PAGE_SIZE || (response.existsNext && response.items.length === 0)) {
			throw new Error("Invalid Stonly guide list page.");
		}

		for (const guide of response.items) {
			if (seen.has(guide.entityId)) {
				throw new Error("Stonly returned the same guide twice while listing the folder.");
			}
			seen.add(guide.entityId);

			if (!options.excludeGuideIds.has(guide.entityId)) {
				guides.push(guide);
			}
		}

		existsNext = response.existsNext;
		page += 1;
	}

	return {
		guides: guides.slice(0, options.maxGuides),
		truncated: guides.length > options.maxGuides
	};
};

const errorMessage = (error: unknown): string => {
	const { message, status } = serializeStonlyError(error).error;
	return `${message}${status ? ` (HTTP ${status})` : ""}`;
};

/** Cognigy's chunk error does not say what is wrong, so add the sizes needed to diagnose it. */
const describeChunk = (stepChunk: IStepChunk, chunk: IKnowledgeChunk, index: number, total: number): string => {
	const metadataSizes = Object.entries(chunk.data)
		.map(([key, value]) => `${key}=${String(value).length}`)
		.join(", ");

	return `Step: '${(stepChunk.stepTitle || "(untitled)").slice(0, 100)}' (stepId: ${stepChunk.stepId}, chunk ${index + 1} of ${total}). ` +
		`Text length: ${chunk.text.length} chars. Metadata field lengths: ${metadataSizes}.`;
};

/** Creates or updates one source. Unchanged guides are left alone. */
const syncGuide = async (
	api: IKnowledge.KnowledgeApi,
	source: { externalIdentifier: string; name: string; description: string; tags: string[] },
	stepChunks: IStepChunk[],
	chunks: IKnowledgeChunk[]
): Promise<void> => {
	const contentHashOrTimestamp = hashContent(JSON.stringify({
		version: TRANSFORMATION_VERSION,
		name: source.name,
		description: source.description,
		tags: source.tags,
		chunks
	}));
	let result: { knowledgeSourceId: string } | null;

	try {
		result = await api.upsertKnowledgeSource({
			...source,
			chunkCount: chunks.length,
			contentHashOrTimestamp
		});
	} catch (error) {
		throw new Error(`Failed to save the Knowledge Source: ${errorMessage(error)}`);
	}

	if (result === null) {
		return;
	}

	const knowledgeSourceId = optionalText(result?.knowledgeSourceId);
	if (!knowledgeSourceId) {
		throw new Error("Cognigy did not return a Knowledge Source ID.");
	}

	for (let index = 0; index < chunks.length; index += 1) {
		try {
			await api.createKnowledgeChunk({
				knowledgeSourceId,
				...chunks[index]
			});
		} catch (error) {
			const details = `${errorMessage(error)} ${describeChunk(stepChunks[index], chunks[index], index, chunks.length)}`;

			// The content hash is already stored, so an incomplete source would look unchanged
			// on the next run. Remove it to force a full retry.
			try {
				await api.deleteKnowledgeSource({ knowledgeSourceId });
			} catch (deleteError) {
				throw new Error(`${details} The incomplete source could not be removed, delete it manually: ${errorMessage(deleteError)}`);
			}
			throw new Error(`${details} The incomplete source was removed and is retried on the next run.`);
		}
	}
};

/**
 * Deletes sources of this exact scope only. Excluded guides always go, because the user named
 * them. Other guides go only when a complete listing proves that they left the folder.
 */
export const deleteStaleSources = async (
	api: IKnowledge.KnowledgeApi,
	sources: IKnowledge.KnowledgeSource[],
	scopeKey: string,
	retainedGuideIds: Set<string>,
	excludeGuideIds: Set<string>,
	listingComplete: boolean
): Promise<string[]> => {
	const failures: string[] = [];

	for (const source of sources) {
		const externalIdentifier = source.externalIdentifier || "";
		const guideId = externalIdentifier.slice(scopeKey.length);

		if (!externalIdentifier.startsWith(scopeKey) || !guideId) {
			continue;
		}

		if (excludeGuideIds.has(guideId) || (listingComplete && !retainedGuideIds.has(guideId))) {
			try {
				await api.deleteKnowledgeSource({ knowledgeSourceId: source.knowledgeSourceId });
			} catch (error) {
				failures.push(`Removing the source of guide ${guideId}: ${errorMessage(error)}`);
			}
		}
	}

	return failures;
};

export const stonlyKnowledgeConnector = createKnowledgeConnector({
	type: "stonlyKnowledgeConnector",
	label: "Stonly",
	summary: "Import Stonly guide content into Cognigy Knowledge.",
	fields,
	function: async ({ config, sources, api }) => {
		const connection = config.connection as IStonlyConnection;
		const sourcePrefix = requiredText(config.knowledgeSourcePrefix || DEFAULT_SOURCE_PREFIX, "Knowledge Source Prefix");
		const folderId = requiredInteger(config.folderId, "Folder ID");
		const visibility: StonlyGuideVisibility = optionalBoolean(config.internal, true) ? "internal" : "public";
		const teamId = optionalInteger(config.teamId, "Team ID");
		const recursive = optionalBoolean(config.recursive, true);
		const selectedStatus = optionalText(config.guideStatus);
		const guideStatus = selectedStatus === ANY_GUIDE_STATUS ? undefined : selectedStatus;
		const language = optionalText(config.language);
		const version = optionalText(config.version) || "last_published_version";
		const maxGuides = integerInRange(config.maxGuides, "Maximum Guides", DEFAULT_MAX_GUIDES, MIN_MAX_GUIDES, MAX_MAX_GUIDES);
		const maxChunkCharacters = integerInRange(
			config.maxChunkCharacters,
			"Maximum Chunk Characters",
			DEFAULT_MAX_CHUNK_CHARACTERS,
			MIN_CHUNK_CHARACTERS,
			MAX_CHUNK_CHARACTERS
		);
		const tags = uniqueTags(config.tags);
		const excludeGuideIds = parseExcludeGuideIds(config.excludeGuideIds);
		const scopeKey = buildScopeKey(connection?.region, teamId, folderId);
		let listing: IListGuidesResult;

		try {
			listing = await listAllGuides(connection, { folderId, teamId, recursive, guideStatus, maxGuides, excludeGuideIds });
		} catch (error) {
			throw new Error(`Failed to list guides in Stonly folder ${folderId} (Team ID: ${teamId ?? "not set"}): ${errorMessage(error)}`);
		}

		// A listed guide still exists in Stonly, so its source is kept even when its import fails.
		const retainedGuideIds = new Set(listing.guides.map(guide => guide.entityId));
		const failures: string[] = [];

		// One failing guide must not block the rest of the folder. All failures are reported at the end.
		for (const guide of listing.guides) {
			const candidate: ICandidateGuide = {
				folderName: stripEmoji(guide.entityFolder?.name || "") || "Root",
				guide,
				guideName: stripEmoji(guide.entityName || "") || guide.entityId,
				resolvedLanguage: resolveGuideLanguage(language, guide.entityLanguages),
				visibility
			};

			try {
				let steps: IStonlyExportedStep[];

				try {
					steps = await exportGuide(connection, {
						contentId: guide.entityId,
						language: candidate.resolvedLanguage,
						purpose: "EXPORT",
						teamId,
						version
					});
				} catch (error) {
					throw new Error(`${errorMessage(error)} Requested language: '${language || "(none)"}'. ` +
						`Resolved language sent: '${candidate.resolvedLanguage || "(omitted)"}'. ` +
						`Guide languages: ${(guide.entityLanguages || []).join(", ").slice(0, 200) || "(unknown)"}.`);
				}

				const stepChunks = buildStepChunks(steps, maxChunkCharacters);

				if (stepChunks.length === 0) {
					retainedGuideIds.delete(guide.entityId);
					continue;
				}

				await syncGuide(api, {
					externalIdentifier: `${scopeKey}${guide.entityId}`,
					name: buildSourceName(sourcePrefix, folderId, candidate),
					description: buildSourceDescription(candidate),
					tags
				}, stepChunks, stepChunks.map((stepChunk, index) => ({
					text: stepChunk.text,
					data: buildMetadata(candidate, index, stepChunk)
				})));
			} catch (error) {
				// Provider and Cognigy errors were already redacted where they were caught.
				const message = error instanceof Error ? error.message : errorMessage(error);
				failures.push(`'${candidate.guideName.slice(0, 100)}' (contentId: ${guide.entityId}): ${message}`);
			}
		}

		failures.push(...await deleteStaleSources(api, sources, scopeKey, retainedGuideIds, excludeGuideIds, !listing.truncated));

		if (failures.length > 0) {
			const reported = failures.slice(0, MAX_REPORTED_FAILURES).map(failure => failure.slice(0, MAX_FAILURE_LENGTH));
			const omitted = failures.length - reported.length;

			throw new Error(
				`${failures.length} problem(s) while syncing ${listing.guides.length} guide(s) in Stonly folder ${folderId}. ` +
				`Guides not named here were processed normally. ${reported.join(" | ")}${omitted > 0 ? ` | and ${omitted} more` : ""}`
			);
		}
	}
});
