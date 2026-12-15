import { createKnowledgeConnector, IKnowledge } from "@cognigy/extension-tools";

import { resolveGuideLanguage } from "../lib/language";
import { buildStepChunks, getTextualSteps, IStepChunk } from "../lib/steps";
import { exportGuide, listGuidesInFolder } from "../lib/stonlyClient";
import { capJsonArray, hashContent, stripEmoji } from "../lib/text";
import { IStonlyConnection, IStonlyExportedStep, IStonlyGuideItem, StonlyGuideVisibility } from "../lib/types";
import { integerInRange, optionalBoolean, optionalInteger, optionalText, requiredInteger, requiredText } from "../lib/validation";

const DEFAULT_SOURCE_PREFIX = "Stonly";
const DEFAULT_MAX_GUIDES = 50;
// Found via real production failures (0.5.6-0.5.8): Cognigy's actual Knowledge
// Chunk text limit is 2000 characters, not the 3500 this default used to be.
// Every chunk that failed with the generic "Error while creating chunk"
// message was between 2000 and 3500 chars - comfortably under the old
// default's cap, which is exactly why they were being produced at all. This
// was confirmed directly by the user, not documented anywhere by Cognigy.
const DEFAULT_MAX_CHUNK_CHARACTERS = 2000;
const MIN_MAX_GUIDES = 1;
const MAX_MAX_GUIDES = 500;
const MIN_CHUNK_CHARACTERS = 500;
// Capped at the confirmed real limit rather than the old 12000 - letting this
// field go higher than 2000 just re-creates the same silent failure mode for
// anyone who raises it without knowing why the default changed.
const MAX_CHUNK_CHARACTERS = 2000;
// Same discovered limit reused defensively for metadata JSON fields
// (outgoingChoices/incomingChoices/relatedGuideIds) - a step with many
// branches produced a 3294-char outgoingChoices value that Cognigy rejected.
// Undocumented whether metadata values share the exact same limit as chunk
// text, but capping here is a safe trade: a guide with an unusually branchy
// step loses its least-important/last-listed choices rather than failing to
// sync at all.
const MAX_METADATA_JSON_LENGTH = 2000;
const LIST_PAGE_SIZE = 100;

interface ICandidateGuide {
	guide: IStonlyGuideItem;
	folderName: string;
	visibility: StonlyGuideVisibility;
	resolvedLanguage: string | undefined;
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
					value: ""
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

const buildScopePrefix = (sourcePrefix: string, folderId: number): string => `${sourcePrefix} [folder ${folderId}]: `;

const buildSourceName = (sourcePrefix: string, folderId: number, candidate: ICandidateGuide): string => {
	const guideName = stripEmoji(candidate.guide.entityName || candidate.guide.entityId);
	const folderName = stripEmoji(candidate.folderName);
	return `${buildScopePrefix(sourcePrefix, folderId)}${folderName}/${guideName}`;
};

const buildSourceDescription = (candidate: ICandidateGuide): string => {
	const guideName = candidate.guide.entityName || candidate.guide.entityId || "guide";
	const safeName = guideName
		.replace(/[^A-Za-z0-9]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();

	return safeName
		? `Stonly guide ${safeName}`
		: "Stonly guide";
};

const isSourceInCurrentScope = (
	source: IKnowledge.KnowledgeSource,
	sourcePrefix: string,
	folderId: number
): boolean => {
	const sourceName = source.name || "";
	return sourceName.startsWith(buildScopePrefix(sourcePrefix, folderId));
};

const getContentHash = (steps: IStonlyExportedStep[]): string => {
	const textualSteps = getTextualSteps(steps).map(step => ({
		content: step.content,
		id: step.id,
		title: step.title
	}));

	return hashContent(JSON.stringify(textualSteps));
};

const buildMetadata = (
	candidate: ICandidateGuide,
	chunkIndex: number,
	stepChunk: IStepChunk
): Record<string, string | number | boolean> => {
	const metadata: Record<string, string | number | boolean> = {
		chunkIndex,
		contentId: candidate.guide.entityId,
		folderName: stripEmoji(candidate.folderName),
		guideName: stripEmoji(candidate.guide.entityName || candidate.guide.entityId),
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

const listAllGuides = async (
	connection: IStonlyConnection,
	folderId: number,
	teamId: number | undefined,
	recursive: boolean,
	guideStatus: string | undefined,
	maxGuides: number,
	excludeGuideIds: Set<string>
): Promise<IStonlyGuideItem[]> => {
	const guides: IStonlyGuideItem[] = [];
	let page = 0;
	let existsNext = true;

	while (existsNext && guides.length < maxGuides) {
		const response = await listGuidesInFolder(connection, {
			folderId,
			guideStatus: guideStatus || undefined,
			limit: LIST_PAGE_SIZE,
			page,
			recursive,
			teamId
		});

		// Filtered out here, before the maxGuides cap is applied, so an excluded
		// guide (e.g. an oversized one someone wants to skip) doesn't eat into
		// the budget of guides actually imported.
		const items = (response.items || []).filter(item => !excludeGuideIds.has(item.entityId));

		guides.push(...items);
		existsNext = !!response.existsNext;
		page += 1;
	}

	return guides.length > maxGuides ? guides.slice(0, maxGuides) : guides;
};

export const deleteStaleSources = async (
	api: IKnowledge.KnowledgeApi,
	sources: IKnowledge.KnowledgeSource[],
	seenExternalIdentifiers: Set<string>,
	sourcePrefix: string,
	folderId: number
): Promise<void> => {
	for (const source of sources) {
		const externalIdentifier = source.externalIdentifier || source.name;

		if (isSourceInCurrentScope(source, sourcePrefix, folderId) && !seenExternalIdentifiers.has(externalIdentifier)) {
			await api.deleteKnowledgeSource({
				knowledgeSourceId: source.knowledgeSourceId
			});
		}
	}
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
		const guideStatus = optionalText(config.guideStatus);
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
		const seenExternalIdentifiers = new Set<string>();
		const guides = await listAllGuides(connection, folderId, teamId, recursive, guideStatus, maxGuides, excludeGuideIds);
		const failures: string[] = [];

		// A failure on one guide used to throw immediately and abort the whole
		// run - every guide after the failing one (in Stonly's listing order)
		// would silently never even be attempted, which looks like the sync is
		// "stuck" on one guide even though most of the folder is fine. Each
		// guide is now isolated: a failure is recorded and the loop continues,
		// so the rest of the folder still syncs. All failures are still
		// reported together at the end (as a single thrown error), so the run
		// is visibly marked as having had problems and the diagnostics aren't
		// lost - they're just no longer blocking.
		for (const guide of guides) {
			const externalIdentifier = guide.entityId;

			try {
				const resolvedLanguage = resolveGuideLanguage(language, guide.entityLanguages);
				let steps: IStonlyExportedStep[];

				try {
					steps = await exportGuide(connection, {
						contentId: externalIdentifier,
						language: resolvedLanguage,
						purpose: "EXPORT",
						teamId,
						version
					});
				} catch (error) {
					// Add per-guide language diagnostics to whatever stonlyClient
					// already wrapped the error with, so a recurrence of the
					// "Language not found" 404 (or any other export failure) shows
					// exactly what was requested, what was actually sent, and what
					// Stonly told us was available for this specific guide - without
					// needing another round trip to ask.
					const languageContext = `Requested language: '${language || "(none)"}'. ` +
						`Resolved language sent: '${resolvedLanguage || "(omitted)"}'. ` +
						`Guide's entityLanguages: ${JSON.stringify(guide.entityLanguages || [])}.`;

					if (error instanceof Error) {
						error.message = `${error.message} ${languageContext}`;
					}

					throw error;
				}

				const candidate: ICandidateGuide = {
					folderName: (guide.entityFolder && guide.entityFolder.name) || "Root",
					guide,
					resolvedLanguage,
					visibility
				};

				const stepChunks = buildStepChunks(steps, maxChunkCharacters);

				if (stepChunks.length === 0) {
					continue;
				}

				seenExternalIdentifiers.add(externalIdentifier);

				const source = await api.upsertKnowledgeSource({
					chunkCount: stepChunks.length,
					contentHashOrTimestamp: getContentHash(steps),
					description: buildSourceDescription(candidate),
					externalIdentifier,
					name: buildSourceName(sourcePrefix, folderId, candidate),
					tags
				});

				if (source === null) {
					continue;
				}

				for (let index = 0; index < stepChunks.length; index += 1) {
					const chunkMetadata = buildMetadata(candidate, index, stepChunks[index]);
					const chunkText = stepChunks[index].text;

					try {
						await api.createKnowledgeChunk({
							data: chunkMetadata,
							knowledgeSourceId: source.knowledgeSourceId,
							text: chunkText
						});
					} catch (error) {
						// Cognigy's own "Error while creating chunk in source with id ..."
						// carries no detail about why - it could be chunk text length,
						// an oversized metadata field (e.g. a guide with many
						// outgoingChoices/relatedGuides serialized to JSON), or something
						// else entirely. Append concrete sizes so a failure is
						// self-diagnosing instead of requiring the guide to be re-fetched
						// and re-inspected by hand.
						const metadataFieldSizes = Object.entries(chunkMetadata)
							.map(([key, value]) => `${key}=${typeof value === "string" ? value.length : String(value).length}`)
							.join(", ");
						const chunkContext = `Guide: '${candidate.guide.entityName || candidate.guide.entityId}' (contentId: ${externalIdentifier}). ` +
							`Step: '${stepChunks[index].stepTitle || "(untitled)"}' (stepId: ${stepChunks[index].stepId}, chunk ${index + 1} of ${stepChunks.length}). ` +
							`Text length: ${chunkText.length} chars (maxChunkCharacters: ${maxChunkCharacters}). ` +
							`Metadata field lengths: ${metadataFieldSizes}.`;

						if (error instanceof Error) {
							error.message = `${error.message} ${chunkContext}`;
						}

						throw error;
					}
				}

				// A best-effort cleanup safety net: if this guide's source got
				// created above but a LATER guide in this same run throws and this
				// whole function re-throws at the end, that is fine - Cognigy's own
				// upsert/create calls are not rolled back by this extension, so a
				// successfully-synced guide stays synced regardless of what happens
				// to guides processed after it. Nothing to do here; this comment
				// exists to make that behavior explicit rather than assumed.
			} catch (error) {
				// Isolate the failure to this guide: keep it out of
				// seenExternalIdentifiers removed (it's already added above, before
				// chunk creation, so a transient failure doesn't make deleteStaleSources
				// remove a source that still legitimately exists in Stonly), record the
				// diagnostic message, and move on to the next guide instead of
				// aborting the whole run.
				const guideLabel = guide.entityName || guide.entityId;
				const message = error instanceof Error ? error.message : String(error);
				failures.push(`'${guideLabel}' (contentId: ${externalIdentifier}): ${message}`);
			}
		}

		await deleteStaleSources(api, sources, seenExternalIdentifiers, sourcePrefix, folderId);

		if (failures.length > 0) {
			throw new Error(
				`${failures.length} of ${guides.length} guide(s) in folder ${folderId} failed to sync ` +
				`(other guides in this folder still synced successfully): ${failures.join(" | ")}`
			);
		}
	}
});
