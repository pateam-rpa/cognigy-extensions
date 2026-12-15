export const parseJsonArray = (value: unknown, fieldName: string): unknown[] => {
	if (value == null || value === "") {
		return [];
	}

	if (typeof value === "string") {
		let parsed: unknown;
		try {
			parsed = JSON.parse(value);
		} catch (error) {
			throw new Error(`${fieldName} must be valid JSON.`);
		}

		return parseJsonArray(parsed, fieldName);
	}

	if (!Array.isArray(value)) {
		throw new Error(`${fieldName} must be a JSON array.`);
	}

	return value;
};

export const pruneEmpty = (value: Record<string, unknown>): Record<string, unknown> => {
	const result: Record<string, unknown> = {};

	Object.keys(value).forEach((key: string) => {
		const item = value[key];
		if (item !== undefined && item !== null && item !== "") {
			result[key] = item;
		}
	});

	return result;
};

export const optionalCommaListParam = (value: unknown, maxItems: number, fieldName: string): string[] | undefined => {
	if (value == null || value === "") {
		return undefined;
	}

	const items = String(value)
		.split(",")
		.map((item: string) => item.trim())
		.filter((item: string) => item.length > 0);

	if (items.length === 0) {
		return undefined;
	}

	if (items.length > maxItems) {
		throw new Error(`${fieldName} accepts at most ${maxItems} comma-separated values.`);
	}

	return items;
};
