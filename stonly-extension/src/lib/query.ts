import { pruneEmpty } from "./json";

export const buildQueryParams = (params: Record<string, unknown>): Record<string, unknown> => pruneEmpty(params);

export const optionalBooleanParam = (value: unknown): boolean | undefined => {
	if (value == null || value === "") {
		return undefined;
	}

	if (value === true || value === "true") {
		return true;
	}

	if (value === false || value === "false") {
		return false;
	}

	throw new Error("Boolean field must be true or false.");
};
