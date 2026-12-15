import { createHash } from "crypto";
import { createKnowledgeConnector, IKnowledge } from "@cognigy/extension-tools";

import { fiqlAnd, fiqlBoolean, fiqlEquals, fiqlIn } from "../lib/fiql";
import { chunkText, normalizePlainText, sanitizeDescriptionLabel, stripHtml } from "../lib/text";
import { KNOWLEDGE_API, normalizeBaseUrl, serializeTopdeskError, topdeskRequestWithStatus } from "../lib/topdeskClient";
import { ITopdeskConnection } from "../lib/types";
import { integerInRange, optionalBoolean, optionalText, requiredText } from "../lib/validation";

const DEFAULT_SOURCE_PREFIX = "TOPdesk";
const DEFAULT_VISIBILITY = "ssp";
const DEFAULT_MAX_ITEMS = 100;
const DEFAULT_MAX_CHUNK_CHARACTERS = 2000;
const MIN_MAX_ITEMS = 1;
const MAX_MAX_ITEMS = 1000;
const MIN_CHUNK_CHARACTERS = 500;
const MAX_CHUNK_CHARACTERS = 3000;
const PAGE_SIZE = 100;
const LIST_MEDIA_TYPE = "application/x.topdesk-kb-ki-list-v1+json";
const ITEM_MEDIA_TYPE = "application/x.topdesk-kb-ki-v1+json";
const TRANSFORMATION_VERSION = 2;
const SOURCE_PATTERN = /^topdesk:knowledge:((v2:[a-f0-9]{16}:(?:ssp|public|operator)):[a-f0-9]{16}):item:[A-Za-z0-9_-]+$/;
const DEFAULT_TAGS = [
	"topdesk",
	"knowledge"
];
const VISIBILITY_MODES = ["public", "ssp", "operator"];
const VISIBILITY_LABELS: Record<string, string> = {
	public: "Public",
	ssp: "Self-Service",
	operator: "Operator"
};
const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Fields requested from the Knowledge Base API, so a list call returns the content too. */
export const KNOWLEDGE_ITEM_FIELDS = [
	"title",
	"description",
	"content",
	"keywords",
	"language",
	"status",
	"urls",
	"visibility",
	"news",
	"parent",
	"modificationDate",
	"translation.modificationDate"
].join(",");

const knowledgeFields = (includeOperatorComments: boolean): string =>
	includeOperatorComments ? `${KNOWLEDGE_ITEM_FIELDS},commentsForOperators` : KNOWLEDGE_ITEM_FIELDS;

interface IReference {
	id?: string;
	name?: string;
}

interface IKnowledgeItemContent {
	title?: string;
	description?: string;
	content?: string;
	commentsForOperators?: string;
	keywords?: string;
}

export interface ITopdeskKnowledgeItem extends IKnowledgeItemContent {
	id?: string;
	number?: string;
	language?: string;
	parent?: IReference;
	status?: IReference;
	news?: boolean;
	modificationDate?: string;
	translation?: {
		language?: string;
		content?: IKnowledgeItemContent;
		modificationDate?: string;
	};
	visibility?: {
		sspVisibility?: string;
		sspVisibilityFilteredOnBranches?: boolean;
		sspVisibleFrom?: string;
		sspVisibleUntil?: string;
		publicKnowledgeItem?: boolean;
	};
	urls?: {
		operator?: string;
		ssp?: string;
		public?: string;
	};
}

export interface IKnowledgeScopeOptions {
	origin: string;
	visibility: string;
	language?: string;
	statusNames: string[];
	parentId?: string;
	parentNumber?: string;
	includeNews: boolean;
	includeOperatorComments: boolean;
}

export interface IKnowledgeScope extends IKnowledgeScopeOptions {
	audienceKey: string;
	scopeKey: string;
	scopeLabel: string;
	query: string;
}

export interface IListKnowledgeItemsResult {
	items: ITopdeskKnowledgeItem[];
	truncated: boolean;
}

const fields = [
	{
		key: "connection",
		label: "TOPdesk Connection",
		type: "connection",
		params: {
			connectionType: "topdesk-basic",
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
		key: "visibility",
		label: "Visibility",
		type: "select",
		defaultValue: DEFAULT_VISIBILITY,
		description: "Import unrestricted Self-Service Portal items, public items only, or all operator items. Use a separate store for each audience.",
		params: {
			options: [
				{ label: "Self-Service Portal", value: "ssp" },
				{ label: "Public only", value: "public" },
				{ label: "Operator (all items)", value: "operator" }
			]
		}
	},
	{
		key: "language",
		label: "Language",
		type: "text",
		description: "Optional BCP 47 language code, for example en or nl. Empty uses the TOPdesk default language."
	},
	{
		key: "statusNames",
		label: "Status Names",
		type: "chipInput",
		defaultValue: [],
		description: "Optional. Only import items with one of these knowledge item status names."
	},
	{
		key: "parentId",
		label: "Parent ID",
		type: "text",
		description: "Optional. The parent item or folder ID. Leave Parent Item Number empty when using this filter."
	},
	{
		key: "parentNumber",
		label: "Parent Item Number (legacy)",
		type: "text",
		description: "Only available before the TOPdesk folder migration. Use Parent ID for migrated knowledge bases."
	},
	{
		key: "includeNews",
		label: "Include News Items",
		type: "toggle",
		defaultValue: false,
		description: "Also import items marked as news."
	},
	{
		key: "includeOperatorComments",
		label: "Include Comments For Operators",
		type: "toggle",
		defaultValue: false,
		description: "Only available in Operator mode. Adds internal comments to the imported text."
	},
	{
		key: "maxItems",
		label: "Maximum Items",
		type: "number",
		description: "When more items exist than this limit, the import is partial and old sources are retained.",
		defaultValue: DEFAULT_MAX_ITEMS,
		params: {
			min: MIN_MAX_ITEMS,
			max: MAX_MAX_ITEMS
		}
	},
	{
		key: "maxChunkCharacters",
		label: "Maximum Chunk Characters",
		type: "number",
		defaultValue: DEFAULT_MAX_CHUNK_CHARACTERS,
		params: {
			min: MIN_CHUNK_CHARACTERS,
			max: MAX_CHUNK_CHARACTERS
		}
	},
	{
		key: "tags",
		label: "Tags",
		type: "chipInput",
		defaultValue: DEFAULT_TAGS,
		description: "Tags added to each Knowledge Source."
	}
] as const;

const uniqueStrings = (values: unknown[]): string[] => {
	const result: string[] = [];
	const seen = new Set<string>();

	for (const value of values) {
		const text = typeof value === "string" ? value.trim() : "";
		const key = text.toLowerCase();

		if (text && !seen.has(key)) {
			result.push(text);
			seen.add(key);
		}
	}

	return result;
};

export const uniqueTags = (value: unknown): string[] => uniqueStrings([
	...DEFAULT_TAGS,
	...(Array.isArray(value) ? value : [])
]);

export const validateVisibility = (value: unknown): string => {
	const visibility = (optionalText(value) || DEFAULT_VISIBILITY).toLowerCase();

	if (!VISIBILITY_MODES.includes(visibility)) {
		throw new Error(`Visibility must be one of: ${VISIBILITY_MODES.join(", ")}.`);
	}

	return visibility;
};

export const validateLanguage = (value: unknown): string | undefined => {
	const language = optionalText(value);

	if (language && !LANGUAGE_PATTERN.test(language)) {
		throw new Error("Language must be a BCP 47 code, for example en or nl.");
	}

	return language;
};

/** FIQL for GET /knowledgeItems. Archived items are never imported. */
export const buildKnowledgeQuery = (options: IKnowledgeScopeOptions): string => {
	if (options.parentId && options.parentNumber) {
		throw new Error("Specify either Parent ID or Parent Item Number, not both.");
	}

	let visibilityClause: string | undefined;

	if (options.visibility === "public") {
		visibilityClause = fiqlBoolean("visibility.publicKnowledgeItem", true);
	} else if (options.visibility === "ssp") {
		visibilityClause = fiqlIn("visibility.sspVisibility", ["VISIBLE", "VISIBLE_IN_PERIOD"]);
	}

	return fiqlAnd([
		fiqlBoolean("archived", false),
		options.includeNews ? undefined : fiqlBoolean("news", false),
		visibilityClause,
		options.visibility === "ssp" ? fiqlBoolean("visibility.sspVisibilityFilteredOnBranches", false) : undefined,
		options.statusNames.length > 0 ? fiqlIn("status.name", options.statusNames) : undefined,
		options.parentId ? fiqlEquals("parent.id", options.parentId) : undefined,
		options.parentNumber ? fiqlEquals("parent.number", options.parentNumber) : undefined
	]) as string;
};

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

export const resolveKnowledgeScope = (options: IKnowledgeScopeOptions): IKnowledgeScope => {
	if (options.includeOperatorComments && options.visibility !== "operator") {
		throw new Error("Comments for operators require Operator visibility.");
	}

	const origin = normalizeBaseUrl(options.origin);
	const query = buildKnowledgeQuery(options);
	const fingerprint = JSON.stringify({
		language: (options.language || "").toLowerCase(),
		statusNames: options.statusNames.map((name: string) => name.toLowerCase()).sort(),
		parentId: options.parentId || "",
		parentNumber: options.parentNumber || "",
		includeNews: options.includeNews
	});
	const audience = `v2:${digest(origin).slice(0, 16)}:${options.visibility}`;

	return {
		...options,
		origin,
		query,
		audienceKey: audience,
		scopeKey: `${audience}:${digest(fingerprint).slice(0, 16)}`,
		scopeLabel: [VISIBILITY_LABELS[options.visibility], options.language].filter(Boolean).join(" ")
	};
};

const itemContent = (item: ITopdeskKnowledgeItem): IKnowledgeItemContent => {
	const translated = item.translation && item.translation.content ? item.translation.content : {};

	return {
		title: translated.title || item.title,
		description: translated.description || item.description,
		content: translated.content || item.content,
		commentsForOperators: translated.commentsForOperators || item.commentsForOperators,
		keywords: translated.keywords || item.keywords
	};
};

const hasBody = (item: ITopdeskKnowledgeItem): boolean => {
	const content = itemContent(item);
	return !!(content.title || content.description || content.content);
};

/** TOPdesk returns UTC timestamps. Reject invalid calendar dates even if Date.parse normalizes them. */
const parseBoundary = (value: unknown): number => {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:?00)$/.test(value)) {
		return NaN;
	}

	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
};

/** Undefined denotes an ambiguous response, which must never authorize cleanup. */
const visibilityDecision = (item: ITopdeskKnowledgeItem, visibility: string, now: Date): boolean | undefined => {
	if (visibility === "operator") {
		return true;
	}

	const itemVisibility = item.visibility || {};

	if (visibility === "public") {
		return typeof itemVisibility.publicKnowledgeItem === "boolean" ? itemVisibility.publicKnowledgeItem : undefined;
	}

	if (visibility !== "ssp" || typeof itemVisibility.sspVisibilityFilteredOnBranches !== "boolean" ||
		!["VISIBLE", "NOT_VISIBLE", "VISIBLE_IN_PERIOD"].includes(itemVisibility.sspVisibility)) {
		return undefined;
	}

	if (itemVisibility.sspVisibilityFilteredOnBranches || itemVisibility.sspVisibility === "NOT_VISIBLE") {
		return false;
	}

	if (itemVisibility.sspVisibility === "VISIBLE") {
		return true;
	}

	const from = parseBoundary(itemVisibility.sspVisibleFrom);
	const until = parseBoundary(itemVisibility.sspVisibleUntil);

	return from <= until ? from <= now.getTime() && until >= now.getTime() : undefined;
};

export const isVisibleNow = (item: ITopdeskKnowledgeItem, visibility: string, now: Date = new Date()): boolean =>
	visibilityDecision(item, visibility, now) === true;

const checkVisibility = (item: ITopdeskKnowledgeItem, scope: IKnowledgeScope): boolean => {
	const visible = visibilityDecision(item, scope.visibility, new Date());

	if (visible === undefined) {
		throw new Error(`Incomplete TOPdesk visibility information for knowledge item ${item.id}.`);
	}

	return visible;
};

const isItem = (value: unknown): value is ITopdeskKnowledgeItem => {
	const id = (value as ITopdeskKnowledgeItem)?.id;
	return typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id);
};

const listPage = async (
	connection: ITopdeskConnection,
	scope: IKnowledgeScope,
	start: number,
	pageSize: number,
	seen: Set<string>,
	probe = false
): Promise<{ items: ITopdeskKnowledgeItem[]; continuation: boolean }> => {
	const { status, data } = await topdeskRequestWithStatus<{ item?: unknown; next?: unknown; prev?: unknown }>(connection, {
		method: "GET",
		path: `${KNOWLEDGE_API}/knowledgeItems`,
		headers: { Accept: LIST_MEDIA_TYPE },
		params: {
			start,
			page_size: pageSize,
			fields: probe ? undefined : knowledgeFields(scope.includeOperatorComments),
			query: scope.query,
			language: scope.language
		}
	});

	// Only the documented list envelope can authorize cleanup. A 200 error object can also contain item: [].
	if ((status !== 200 && status !== 206) || !Array.isArray(data?.item) || data.item.length > pageSize ||
		Object.keys(data).some(key => !["item", "next", "prev"].includes(key))) {
		throw new Error("Invalid TOPdesk knowledge list response.");
	}

	const items = data.item;
	if (data.prev !== undefined && (!start || typeof data.prev !== "string" || !data.prev.trim())) {
		throw new Error("Invalid TOPdesk knowledge previous page.");
	}
	if (data.next !== undefined) {
		// Check the offset without ever following a server-supplied link.
		const offsets = typeof data.next === "string" ? new URL(data.next, scope.origin).searchParams.getAll("start") : [];
		if (offsets.length !== 1 || offsets[0] !== String(start + items.length)) {
			throw new Error("Invalid TOPdesk knowledge continuation.");
		}
	}
	if (!items.length && (status === 206 || data.next)) {
		throw new Error("Empty TOPdesk knowledge page claims more results.");
	}

	for (const item of items) {
		if (!isItem(item) || seen.has(item.id)) {
			throw new Error("Invalid or repeated TOPdesk knowledge item identifier.");
		}
		seen.add(item.id);
	}

	return { items, continuation: status === 206 || !!data.next };
};

/**
 * Pages GET /knowledgeItems with start/page_size until the list ends or maxItems is reached.
 * truncated = true when more items may exist beyond the cap (stale cleanup is then skipped).
 */
export const listKnowledgeItems = async (
	connection: ITopdeskConnection,
	scope: IKnowledgeScope,
	maxItems: number
): Promise<IListKnowledgeItemsResult> => {
	const items: ITopdeskKnowledgeItem[] = [];
	const seen = new Set<string>();
	let continuation = false;

	while (items.length < maxItems) {
		const pageSize = Math.min(PAGE_SIZE, maxItems - items.length);
		const page = await listPage(connection, scope, items.length, pageSize, seen);
		if (continuation && !page.items.length) {
			throw new Error("TOPdesk knowledge continuation returned no items.");
		}

		items.push(...page.items);
		continuation = page.continuation;
		if (!continuation && page.items.length < pageSize) {
			return { items, truncated: false };
		}
	}

	// Exactly at the cap: probe for one more item so a complete crawl still allows stale cleanup.
	const probe = await listPage(connection, scope, items.length, 1, seen, true);
	if (continuation && !probe.items.length) {
		throw new Error("TOPdesk knowledge probe contradicts the preceding page.");
	}
	return { items, truncated: probe.items.length > 0 };
};

export const getKnowledgeItem = async (
	connection: ITopdeskConnection,
	identifier: string,
	language?: string,
	includeOperatorComments = false
): Promise<ITopdeskKnowledgeItem> => {
	const { status, data } = await topdeskRequestWithStatus<unknown>(connection, {
		method: "GET",
		path: `${KNOWLEDGE_API}/knowledgeItems/${encodeURIComponent(identifier)}`,
		headers: { Accept: ITEM_MEDIA_TYPE },
		params: {
			fields: knowledgeFields(includeOperatorComments),
			language
		}
	});

	if (status !== 200 || !isItem(data) || data.id !== identifier || !hasBody(data)) {
		throw new Error("Invalid TOPdesk knowledge detail response.");
	}
	return data;
};

export const buildItemText = (item: ITopdeskKnowledgeItem, includeOperatorComments: boolean, onInvalidEntity?: () => void): string => {
	const content = itemContent(item);
	const parts = [
		content.title ? normalizePlainText(content.title, onInvalidEntity) : undefined,
		content.description ? stripHtml(content.description, onInvalidEntity) : undefined,
		content.content ? stripHtml(content.content, onInvalidEntity) : undefined,
		content.keywords ? `Keywords: ${normalizePlainText(content.keywords, onInvalidEntity)}` : undefined,
		includeOperatorComments && content.commentsForOperators ? `Comments for operators: ${stripHtml(content.commentsForOperators, onInvalidEntity)}` : undefined
	].filter(Boolean);

	return parts.join("\n\n");
};

export const buildExternalIdentifier = (scopeKey: string, itemId: string): string => `topdesk:knowledge:${scopeKey}:item:${itemId}`;

/** Only our versioned identifiers establish origin and audience. Never infer ownership of legacy sources. */
const checkSourceAudience = (sources: IKnowledge.KnowledgeSource[], scope: IKnowledgeScope): void => {
	for (const source of sources) {
		const match = SOURCE_PATTERN.exec(source.externalIdentifier || "");
		if (match && match[2] !== scope.audienceKey) {
			throw new Error("Existing TOPdesk sources use another host or audience. Use a separate Knowledge Store.");
		}
	}
};

const buildSourceName = (sourcePrefix: string, scope: IKnowledgeScope, item: ITopdeskKnowledgeItem): string => {
	const title = normalizePlainText(itemContent(item).title || "Untitled knowledge item");
	const label = [item.number, title].filter(Boolean).join(" ");
	const suffix = digest(buildExternalIdentifier(scope.scopeKey, item.id)).slice(0, 12);

	return `${sourcePrefix}: ${scope.scopeLabel}: ${label} [${suffix}]`;
};

const buildSourceDescription = (item: ITopdeskKnowledgeItem): string => {
	const label = sanitizeDescriptionLabel(itemContent(item).title || item.number || item.id || "item");
	return label ? `TOPdesk knowledge item ${label}` : "TOPdesk knowledge item";
};

const buildMetadata = (
	item: ITopdeskKnowledgeItem,
	scope: IKnowledgeScope
): Record<string, string | number | boolean> => {
	const metadata: Record<string, string | number | boolean> = {
		itemId: String(item.id || ""),
		source: "topdesk",
		scopeKey: scope.scopeKey
	};
	const optionalMetadata: Record<string, unknown> = {
		number: item.number,
		language: (item.translation && item.translation.language) || item.language || scope.language,
		status: item.status && item.status.name,
		keywords: itemContent(item).keywords,
		publicUrl: item.urls && item.urls.public,
		sspUrl: item.urls && item.urls.ssp,
		modificationDate: (item.translation && item.translation.modificationDate) || item.modificationDate
	};

	Object.keys(optionalMetadata).forEach((key: string) => {
		const value = optionalMetadata[key];

		if (value !== undefined && value !== null && value !== "") {
			metadata[key] = String(value);
		}
	});

	return metadata;
};

export const deleteStaleSources = async (
	api: IKnowledge.KnowledgeApi,
	sources: IKnowledge.KnowledgeSource[],
	seenExternalIdentifiers: Set<string>,
	scope: IKnowledgeScope
): Promise<void> => {
	for (const source of sources) {
		const externalIdentifier = source.externalIdentifier || "";

		if (SOURCE_PATTERN.exec(externalIdentifier)?.[1] === scope.scopeKey && !seenExternalIdentifiers.has(externalIdentifier)) {
			try {
				await api.deleteKnowledgeSource({ knowledgeSourceId: source.knowledgeSourceId });
			} catch (error) {
				throw new Error(`Failed to delete stale TOPdesk knowledge source: ${errorMessage(error)}`);
			}
		}
	}
};

/** Prefers TOPdesk's own error text (and HTTP status) over the generic HTTP client message. */
const errorMessage = (error: unknown): string => {
	const serialized = serializeTopdeskError(error).error;
	const status = serialized.status ? ` (HTTP ${serialized.status})` : "";

	return `${serialized.message || "Unknown error"}${status}`;
};

export const topdeskKnowledgeConnector = createKnowledgeConnector({
	type: "topdeskKnowledgeConnector",
	label: "TOPdesk Knowledge Items",
	summary: "Import TOPdesk knowledge items into Cognigy Knowledge.",
	fields,
	function: async ({ config, sources, api }) => {
		const connection = config.connection as ITopdeskConnection;
		const sourcePrefix = requiredText(config.knowledgeSourcePrefix || DEFAULT_SOURCE_PREFIX, "Knowledge Source Prefix");
		const maxItems = integerInRange(config.maxItems, "Maximum Items", DEFAULT_MAX_ITEMS, MIN_MAX_ITEMS, MAX_MAX_ITEMS);
		const maxChunkCharacters = integerInRange(
			config.maxChunkCharacters,
			"Maximum Chunk Characters",
			DEFAULT_MAX_CHUNK_CHARACTERS,
			MIN_CHUNK_CHARACTERS,
			MAX_CHUNK_CHARACTERS
		);
		const tags = uniqueTags(config.tags);
		const scope = resolveKnowledgeScope({
			origin: connection?.host,
			visibility: validateVisibility(config.visibility),
			language: validateLanguage(config.language),
			statusNames: uniqueStrings(Array.isArray(config.statusNames) ? config.statusNames : []),
			parentId: optionalText(config.parentId),
			parentNumber: optionalText(config.parentNumber),
			includeNews: optionalBoolean(config.includeNews, false),
			includeOperatorComments: optionalBoolean(config.includeOperatorComments, false)
		});
		checkSourceAudience(sources, scope);
		let result: IListKnowledgeItemsResult;

		try {
			result = await listKnowledgeItems(connection, scope, maxItems);
		} catch (error) {
			throw new Error(`Failed to list TOPdesk knowledge items: ${errorMessage(error)}`);
		}

		const seenExternalIdentifiers = new Set<string>();

		for (const listedItem of result.items) {
			if (!checkVisibility(listedItem, scope)) {
				continue;
			}

			let item = listedItem;

			if (!hasBody(item)) {
				try {
					const detail = await getKnowledgeItem(connection, listedItem.id, scope.language, scope.includeOperatorComments);
					if (!checkVisibility(detail, scope)) {
						continue;
					}
					item = { ...listedItem, ...detail };
				} catch (error) {
					throw new Error(`Failed to read TOPdesk knowledge item ${listedItem.number || listedItem.id}: ${errorMessage(error)}`);
				}
			}

			const metadata = buildMetadata(item, scope);
			const text = buildItemText(item, scope.includeOperatorComments, () => {
				metadata.invalidHtmlEntity = true;
			});
			const chunks = chunkText(text, maxChunkCharacters);

			if (chunks.length === 0) {
				throw new Error(`No usable content for TOPdesk knowledge item ${item.id}.`);
			}

			const externalIdentifier = buildExternalIdentifier(scope.scopeKey, String(item.id));
			seenExternalIdentifiers.add(externalIdentifier);

			const name = buildSourceName(sourcePrefix, scope, item);
			const description = buildSourceDescription(item);
			// Fixed key order and ordered text capture every output change, including equal-count re-chunking.
			const contentHashOrTimestamp = digest(JSON.stringify({
				version: TRANSFORMATION_VERSION, name, description, tags, metadata, chunks
			}));
			let source: { knowledgeSourceId: string } | null;

			try {
				source = await api.upsertKnowledgeSource({
					name,
					description,
					tags,
					chunkCount: chunks.length,
					contentHashOrTimestamp,
					externalIdentifier
				});
			} catch (error) {
				throw new Error(`Failed to upsert TOPdesk knowledge item ${item.number || item.id}: ${errorMessage(error)}`);
			}

			if (source === null) {
				continue;
			}
			if (typeof source?.knowledgeSourceId !== "string" || !source.knowledgeSourceId.trim()) {
				throw new Error(`Missing Cognigy source ID after upserting TOPdesk knowledge item ${item.id}.`);
			}

			for (let index = 0; index < chunks.length; index += 1) {
				try {
					await api.createKnowledgeChunk({
						knowledgeSourceId: source.knowledgeSourceId,
						text: chunks[index],
						data: { ...metadata, chunkIndex: index }
					});
				} catch (error) {
					throw new Error(`Failed to create TOPdesk knowledge item ${item.number || item.id} chunk ${index + 1}/${chunks.length}: ${errorMessage(error)}`);
				}
			}
		}

		if (!result.truncated) {
			await deleteStaleSources(api, sources, seenExternalIdentifiers, scope);
		}
	}
});
