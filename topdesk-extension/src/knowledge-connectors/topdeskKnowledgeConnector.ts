import { createHash } from "crypto";
import { createKnowledgeConnector, IKnowledge } from "@cognigy/extension-tools";

import { fiqlAnd, fiqlBoolean, fiqlEquals, fiqlIn } from "../lib/fiql";
import { chunkText, normalizePlainText, sanitizeDescriptionLabel, stripHtml } from "../lib/text";
import { KNOWLEDGE_API, serializeTopdeskError, topdeskRequest, topdeskRequestWithStatus } from "../lib/topdeskClient";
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
	"commentsForOperators",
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
	visibility: string;
	language?: string;
	statusNames: string[];
	parentNumber?: string;
	includeNews: boolean;
	includeOperatorComments: boolean;
}

export interface IKnowledgeScope extends IKnowledgeScopeOptions {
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
		description: "Which knowledge items to import: visible in the Self-Service Portal, public items only, or every item operators can see.",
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
		key: "parentNumber",
		label: "Parent Item Number",
		type: "text",
		description: "Optional. Only import items directly under this parent knowledge item number."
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
		description: "Add the internal comments for operators to the imported text. Leave off for customer-facing agents."
	},
	{
		key: "maxItems",
		label: "Maximum Items",
		type: "number",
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
		options.statusNames.length > 0 ? fiqlIn("status.name", options.statusNames) : undefined,
		options.parentNumber ? fiqlEquals("parent.number", options.parentNumber) : undefined
	]) as string;
};

export const resolveKnowledgeScope = (options: IKnowledgeScopeOptions): IKnowledgeScope => {
	const query = buildKnowledgeQuery(options);
	const fingerprint = JSON.stringify({
		visibility: options.visibility,
		language: (options.language || "").toLowerCase(),
		statusNames: options.statusNames.map((name: string) => name.toLowerCase()).sort(),
		parentNumber: options.parentNumber || "",
		includeNews: options.includeNews
	});
	const hash = createHash("sha1").update(fingerprint).digest("hex").slice(0, 12);

	return {
		...options,
		query,
		scopeKey: `${options.visibility}:${hash}`,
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

/** VISIBLE_IN_PERIOD items are only imported while "now" is inside their window. */
export const isVisibleNow = (item: ITopdeskKnowledgeItem, visibility: string, now: Date = new Date()): boolean => {
	if (visibility !== "ssp") {
		return true;
	}

	const itemVisibility = item.visibility || {};

	if (itemVisibility.sspVisibility !== "VISIBLE_IN_PERIOD") {
		return true;
	}

	const from = itemVisibility.sspVisibleFrom ? Date.parse(itemVisibility.sspVisibleFrom) : NaN;
	const until = itemVisibility.sspVisibleUntil ? Date.parse(itemVisibility.sspVisibleUntil) : NaN;

	return (Number.isNaN(from) || from <= now.getTime()) && (Number.isNaN(until) || until >= now.getTime());
};

const listPage = (value: unknown): { items: ITopdeskKnowledgeItem[]; next?: string } => {
	if (Array.isArray(value)) {
		return { items: value };
	}

	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		return {
			items: Array.isArray(record.item) ? record.item as ITopdeskKnowledgeItem[] : [],
			next: typeof record.next === "string" && record.next ? record.next : undefined
		};
	}

	return { items: [] };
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
	let start = 0;

	while (items.length < maxItems) {
		const pageSize = Math.min(PAGE_SIZE, maxItems - items.length);
		const response = await topdeskRequestWithStatus<unknown>(connection, {
			method: "GET",
			path: `${KNOWLEDGE_API}/knowledgeItems`,
			params: {
				start,
				page_size: pageSize,
				fields: KNOWLEDGE_ITEM_FIELDS,
				query: scope.query,
				language: scope.language
			}
		});
		const page = listPage(response.data);

		items.push(...page.items);
		start += page.items.length;

		const hasMore = page.items.length > 0 && (response.status === 206 || !!page.next || page.items.length === pageSize);

		if (!hasMore) {
			return { items, truncated: false };
		}
	}

	// Exactly at the cap: probe for one more item so a complete crawl still allows stale cleanup.
	const probe = await topdeskRequestWithStatus<unknown>(connection, {
		method: "GET",
		path: `${KNOWLEDGE_API}/knowledgeItems`,
		params: {
			start,
			page_size: 1,
			query: scope.query,
			language: scope.language
		}
	});

	return { items: items.slice(0, maxItems), truncated: listPage(probe.data).items.length > 0 };
};

export const getKnowledgeItem = async (
	connection: ITopdeskConnection,
	identifier: string,
	language?: string
): Promise<ITopdeskKnowledgeItem> => {
	return topdeskRequest<ITopdeskKnowledgeItem>(connection, {
		method: "GET",
		path: `${KNOWLEDGE_API}/knowledgeItems/${encodeURIComponent(identifier)}`,
		params: {
			fields: KNOWLEDGE_ITEM_FIELDS,
			language
		}
	});
};

export const buildItemText = (item: ITopdeskKnowledgeItem, includeOperatorComments: boolean): string => {
	const content = itemContent(item);
	const parts = [
		content.title,
		content.description ? stripHtml(content.description) : undefined,
		content.content ? stripHtml(content.content) : undefined,
		content.keywords ? `Keywords: ${content.keywords}` : undefined,
		includeOperatorComments && content.commentsForOperators ? `Comments for operators: ${stripHtml(content.commentsForOperators)}` : undefined
	]
		.map((part: string | undefined) => part ? normalizePlainText(part) : "")
		.filter(Boolean);

	return parts.join("\n\n");
};

export const buildExternalIdentifier = (scopeKey: string, itemId: string): string => `topdesk:knowledge:${scopeKey}:item:${itemId}`;

const buildSourceName = (sourcePrefix: string, scope: IKnowledgeScope, item: ITopdeskKnowledgeItem): string => {
	const title = normalizePlainText(itemContent(item).title || "Untitled knowledge item");
	const label = [item.number, title].filter(Boolean).join(" ");

	return `${sourcePrefix}: ${scope.scopeLabel}: ${label}`;
};

const buildSourceDescription = (item: ITopdeskKnowledgeItem): string => {
	const label = sanitizeDescriptionLabel(itemContent(item).title || item.number || item.id || "item");
	return label ? `TOPdesk knowledge item ${label}` : "TOPdesk knowledge item";
};

export const getContentHashOrTimestamp = (item: ITopdeskKnowledgeItem, scope: IKnowledgeScope): string => {
	return [
		(item.translation && item.translation.modificationDate) || item.modificationDate || item.id,
		(item.translation && item.translation.language) || item.language || scope.language || "default",
		scope.includeOperatorComments ? "comments" : "no-comments"
	].join("|");
};

const buildMetadata = (
	item: ITopdeskKnowledgeItem,
	scope: IKnowledgeScope,
	chunkIndex: number
): Record<string, string | number | boolean> => {
	const metadata: Record<string, string | number | boolean> = {
		itemId: String(item.id || ""),
		chunkIndex,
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
	const prefix = `topdesk:knowledge:${scope.scopeKey}:item:`;

	for (const source of sources) {
		const externalIdentifier = source.externalIdentifier || "";

		if (externalIdentifier.startsWith(prefix) && !seenExternalIdentifiers.has(externalIdentifier)) {
			await api.deleteKnowledgeSource({
				knowledgeSourceId: source.knowledgeSourceId
			});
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
			visibility: validateVisibility(config.visibility),
			language: validateLanguage(config.language),
			statusNames: uniqueStrings(Array.isArray(config.statusNames) ? config.statusNames : []),
			parentNumber: optionalText(config.parentNumber),
			includeNews: optionalBoolean(config.includeNews, false),
			includeOperatorComments: optionalBoolean(config.includeOperatorComments, false)
		});
		let result: IListKnowledgeItemsResult;

		try {
			result = await listKnowledgeItems(connection, scope, maxItems);
		} catch (error) {
			throw new Error(`Failed to list TOPdesk knowledge items: ${errorMessage(error)}`);
		}

		const seenExternalIdentifiers = new Set<string>();

		for (const listedItem of result.items) {
			if (!listedItem.id || !isVisibleNow(listedItem, scope.visibility)) {
				continue;
			}

			let item = listedItem;

			if (!hasBody(item)) {
				try {
					item = { ...listedItem, ...await getKnowledgeItem(connection, listedItem.id, scope.language) };
				} catch (error) {
					throw new Error(`Failed to read TOPdesk knowledge item ${listedItem.number || listedItem.id}: ${errorMessage(error)}`);
				}
			}

			const chunks = chunkText(buildItemText(item, scope.includeOperatorComments), maxChunkCharacters);

			if (chunks.length === 0) {
				continue;
			}

			const externalIdentifier = buildExternalIdentifier(scope.scopeKey, String(item.id));
			seenExternalIdentifiers.add(externalIdentifier);

			let source: { knowledgeSourceId: string } | null;

			try {
				source = await api.upsertKnowledgeSource({
					name: buildSourceName(sourcePrefix, scope, item),
					description: buildSourceDescription(item),
					tags,
					chunkCount: chunks.length,
					contentHashOrTimestamp: getContentHashOrTimestamp(item, scope),
					externalIdentifier
				});
			} catch (error) {
				throw new Error(`Failed to upsert TOPdesk knowledge item ${item.number || item.id}: ${errorMessage(error)}`);
			}

			if (source === null) {
				continue;
			}

			for (let index = 0; index < chunks.length; index += 1) {
				try {
					await api.createKnowledgeChunk({
						knowledgeSourceId: source.knowledgeSourceId,
						text: chunks[index],
						data: buildMetadata(item, scope, index)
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
