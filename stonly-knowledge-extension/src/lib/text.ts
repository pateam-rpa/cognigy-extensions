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

		if (Number.isFinite(codePoint)) {
			return String.fromCodePoint(codePoint);
		}
	}

	return namedEntities[entity.toLowerCase()] || `&${entity};`;
};

const decodeHtmlEntities = (value: string): string => {
	return value.replace(/&([a-z]+|#[0-9]+|#x[a-f0-9]+);/gi, (_match: string, entity: string) => decodeHtmlEntity(entity));
};

// Real production failures: Cognigy's own generic "Error while creating chunk
// in source with id ..." (no further detail) turned out to correlate, in two
// independent reported guides, with an emoji somewhere in the payload - once
// inside the chunk's body text (a step containing "🔋", "💡", "📈", "🚘"), and
// once inside a metadata string field (a guide named "⚠️ Team updates").
// These sit in entirely different Unicode ranges (the first four are
// supplementary-plane pictographs needing surrogate pairs; "⚠" is a
// BMP "Miscellaneous Symbol" paired with a variation selector), which rules
// out "surrogate pair" as the mechanism and points at emoji-as-a-category
// being rejected somewhere in Cognigy's chunk-creation pipeline. Neither
// Cognigy's connector docs nor its REST API docs document any character
// restriction here, so this is a defensive workaround, not a documented
// constraint - stripping emoji is a low-risk trade (they add little to a
// bot's retrievable knowledge text anyway) against a confirmed, repeatable
// failure.
const EMOJI_PATTERN = /\p{Extended_Pictographic}|[‍︎️]/gu;

export const stripEmoji = (value: string): string => {
	if (!value) {
		return value;
	}

	return value
		.replace(EMOJI_PATTERN, "")
		.replace(/[ \t]{2,}/g, " ")
		.trim();
};

export const stripHtml = (value: string): string => {
	if (!value) {
		return "";
	}

	const textWithoutTags = value
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/[ \t]+/g, " ")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return stripEmoji(decodeHtmlEntities(textWithoutTags));
};

const hardSplit = (text: string, maxCharacters: number): string[] => {
	const chunks: string[] = [];
	let remaining = text.trim();

	while (remaining.length > maxCharacters) {
		let splitIndex = remaining.lastIndexOf(" ", maxCharacters);

		if (splitIndex < Math.floor(maxCharacters * 0.5)) {
			splitIndex = maxCharacters;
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

export const hashContent = (value: string): string => {
	return createHash("sha256").update(value, "utf8").digest("hex");
};

// Real production failure: a guide with 161 steps had one step branching into
// dozens of choices, and its serialized outgoingChoices metadata field came
// out at 3294 characters - well past whatever limit Cognigy enforces on
// Knowledge Chunk metadata ("data") field values (undocumented, same as the
// 2000-char chunk text limit found the hard way - assumed to apply here too,
// defensively, since exceeding it is a confirmed failure mode). Rather than
// let an unusually branchy step silently fail the whole guide's sync, this
// drops trailing array entries until the serialized JSON fits, so metadata
// degrades gracefully (losing the least-important/last-listed choices) rather
// than blocking the chunk from being created at all.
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
