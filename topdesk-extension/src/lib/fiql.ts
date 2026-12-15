/**
 * Minimal FIQL builder for TOPdesk query parameters.
 * See https://developers.topdesk.com/tutorial.html#query
 *
 * Values are always double-quoted, with backslashes and quotes escaped, so user input
 * cannot change the structure of the query.
 */

export const quoteFiqlValue = (value: unknown): string => {
	const text = String(value == null ? "" : value);
	return `"${text.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
};

export const fiqlEquals = (selector: string, value: unknown): string => `${selector}==${quoteFiqlValue(value)}`;

export const fiqlNotEquals = (selector: string, value: unknown): string => `${selector}!=${quoteFiqlValue(value)}`;

export const fiqlIn = (selector: string, values: unknown[]): string => {
	return `${selector}=in=(${values.map(quoteFiqlValue).join(",")})`;
};

export const fiqlGreaterOrEqual = (selector: string, value: unknown): string => `${selector}=ge=${quoteFiqlValue(value)}`;

export const fiqlLessOrEqual = (selector: string, value: unknown): string => `${selector}=le=${quoteFiqlValue(value)}`;

/** Boolean comparisons are sent unquoted. */
export const fiqlBoolean = (selector: string, value: boolean): string => `${selector}==${value ? "true" : "false"}`;

/** True when a clause has an OR (",") outside brackets and quotes, so it must be bracketed before AND-ing. */
const hasTopLevelOr = (clause: string): boolean => {
	let depth = 0;
	let quote: string | undefined;

	for (let index = 0; index < clause.length; index += 1) {
		const character = clause[index];

		if (quote) {
			if (character === "\\") {
				index += 1;
			} else if (character === quote) {
				quote = undefined;
			}
		} else if (character === "\"" || character === "'") {
			quote = character;
		} else if (character === "(") {
			depth += 1;
		} else if (character === ")") {
			depth -= 1;
		} else if (character === "," && depth === 0) {
			return true;
		}
	}

	return false;
};

/** Joins clauses with AND (";"). Empty clauses are dropped; clauses with a top-level OR are bracketed. */
export const fiqlAnd = (clauses: Array<string | undefined | null>): string | undefined => {
	const parts = clauses
		.map((clause: string | undefined | null) => clause ? clause.trim() : "")
		.filter(Boolean);

	if (parts.length === 0) {
		return undefined;
	}

	return parts.length === 1 ? parts[0] : parts.map((part: string) => hasTopLevelOr(part) ? `(${part})` : part).join(";");
};
