import { createHash } from "crypto";

const decodeHtmlEntity = (entity: string): string => {
	const namedEntities: Record<string, string> = {
		amp: "&",
		apos: "'",
		gt: ">",
		lt: "<",
		nbsp: " ",
		quot: "\""
	};
	const numericMatch = entity.match(/^#(x[a-f0-9]+|\d+)$/i);

	if (numericMatch) {
		const rawValue = numericMatch[1].toLowerCase();
		const codePoint = rawValue.startsWith("x")
			? Number.parseInt(rawValue.slice(1), 16)
			: Number.parseInt(rawValue, 10);

		if (codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)) {
			return String.fromCodePoint(codePoint);
		}
		return "\ufffd";
	}

	const decoded = namedEntities[entity.toLowerCase()];
	return typeof decoded === "string" ? decoded : `&${entity};`;
};

const decodeHtmlEntities = (value: string): string => {
	return value.replace(/&([a-z]+|#[0-9]+|#x[a-f0-9]+);/gi, (_match: string, entity: string) => decodeHtmlEntity(entity));
};

/** Emoji add no retrievable knowledge and have been present in chunks that Cognigy rejected. */
const EMOJI_PATTERN = /\p{Extended_Pictographic}|[\u200d\ufe0e\ufe0f]/gu;

export const stripEmoji = (value: string): string => {
	return value
		.replace(EMOJI_PATTERN, "")
		.replace(/[ \t]{2,}/g, " ")
		.trim();
};

export const stripHtml = (value: string): string => {
	const textWithoutTags = value
		.replace(/<script\b[\s\S]*?(?:<\/script>|$)/gi, " ")
		.replace(/<style\b[\s\S]*?(?:<\/style>|$)/gi, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
		.replace(/<[a-z!/?][^<>]*>/gi, " ");

	return stripEmoji(normalizePlainText(textWithoutTags));
};

const hardSplit = (text: string, maxCharacters: number): string[] => {
	const chunks: string[] = [];
	let remaining = text.trim();

	while (remaining.length > maxCharacters) {
		let splitIndex = remaining.lastIndexOf(" ", maxCharacters);

		if (splitIndex < Math.floor(maxCharacters * 0.5)) {
			splitIndex = maxCharacters;
		}

		// Keep supplementary characters decoded from numeric entities in one chunk.
		if (splitIndex > 1 && /[\ud800-\udbff]/.test(remaining[splitIndex - 1]) && /[\udc00-\udfff]/.test(remaining[splitIndex])) {
			splitIndex -= 1;
		}

		chunks.push(remaining.slice(0, splitIndex).trim());
		remaining = remaining.slice(splitIndex).trim();
	}

	if (remaining) {
		chunks.push(remaining);
	}

	return chunks;
};

export const chunkText = (text: string, maxCharacters: number): string[] => {
	const paragraphs = text
		.replace(/\r\n?/g, "\n")
		.split(/\n{2,}/)
		.map((paragraph: string) => paragraph.trim())
		.filter(Boolean);
	const chunks: string[] = [];
	let currentChunk = "";

	for (const paragraph of paragraphs) {
		if (paragraph.length > maxCharacters) {
			if (currentChunk) {
				chunks.push(currentChunk);
				currentChunk = "";
			}

			chunks.push(...hardSplit(paragraph, maxCharacters));
			continue;
		}

		const nextChunk = currentChunk ? `${currentChunk}\n\n${paragraph}` : paragraph;

		if (nextChunk.length > maxCharacters) {
			if (currentChunk) {
				chunks.push(currentChunk);
			}

			currentChunk = paragraph;
		} else {
			currentChunk = nextChunk;
		}
	}

	if (currentChunk) {
		chunks.push(currentChunk);
	}

	return chunks;
};

const normalizePlainText = (value: string): string => {
	return decodeHtmlEntities(value)
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+/g, " ")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
};

export const hashContent = (value: string): string => {
	return createHash("sha256").update(value, "utf8").digest("hex");
};

/** Drops trailing entries until the JSON fits, because Cognigy rejects chunks with oversized metadata. */
export const capJsonArray = <T>(items: T[], maxLength: number): { json: string; truncated: boolean } => {
	let current = items;
	let json = JSON.stringify(current);
	let truncated = false;

	while (json.length > maxLength && current.length > 0) {
		current = current.slice(0, current.length - 1);
		json = JSON.stringify(current);
		truncated = true;
	}

	return { json, truncated };
};
