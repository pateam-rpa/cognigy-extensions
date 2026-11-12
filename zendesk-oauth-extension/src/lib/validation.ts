export const optionalText = (value: unknown): string | undefined => {
	if (value === undefined || value === null) {
		return undefined;
	}

	const text = String(value).trim();
	return text ? text : undefined;
};

export const requiredText = (value: unknown, label: string): string => {
	const text = optionalText(value);

	if (!text) {
		throw new Error(`${label} is required.`);
	}

	return text;
};

/** Strict positive integer: plain decimal digits only, no floats, hex or exponents. */
export const positiveInteger = (value: unknown, label: string): number => {
	const text = requiredText(value, label);

	if (!/^[0-9]+$/.test(text)) {
		throw new Error(`${label} must be a positive whole number.`);
	}

	const parsed = Number(text);

	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		throw new Error(`${label} must be a positive whole number.`);
	}

	return parsed;
};

/** Accepts a parsed JSON value or a JSON string. */
export const parseJsonValue = (value: unknown, label: string): unknown => {
	if (typeof value !== "string") {
		return value;
	}

	const text = value.trim();

	if (!text) {
		return undefined;
	}

	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`${label} must be valid JSON.`);
	}
};

export const optionalJsonArray = (value: unknown, label: string): unknown[] | undefined => {
	const parsed = parseJsonValue(value, label);

	if (parsed === undefined || parsed === null) {
		return undefined;
	}

	if (!Array.isArray(parsed)) {
		throw new Error(`${label} must be a JSON array.`);
	}

	return parsed;
};
