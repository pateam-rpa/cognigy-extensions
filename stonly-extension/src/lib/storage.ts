import { IStorageConfig } from "./types";

export const storageFields = (defaultKey: string): any[] => [
	{
		key: "storeLocation",
		type: "select",
		label: {
			default: "Where to store the result"
		},
		defaultValue: "input",
		params: {
			options: [
				{
					label: "Input",
					value: "input"
				},
				{
					label: "Context",
					value: "context"
				}
			],
			required: true
		}
	},
	{
		key: "inputKey",
		type: "cognigyText",
		label: {
			default: "Input Key to store Result"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "input"
		}
	},
	{
		key: "contextKey",
		type: "cognigyText",
		label: {
			default: "Context Key to store Result"
		},
		defaultValue: defaultKey,
		condition: {
			key: "storeLocation",
			value: "context"
		}
	}
];

export const storageSection = {
	key: "storage",
	label: {
		default: "Storage Option"
	},
	defaultCollapsed: true,
	fields: [
		"storeLocation",
		"inputKey",
		"contextKey"
	]
};

const MAX_BYTES = 60 * 1024;
const RESERVED = new Set(["__proto__", "prototype", "constructor"]);
const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/** Check encoded bytes, including JSON escaping. Never silently truncate a result. */
export const prepareResult = (value: unknown): unknown => {
	const encoded = JSON.stringify(value);
	if (encoded === undefined) {
		throw new Error("Missing Stonly result.");
	}
	if (Buffer.byteLength(encoded, "utf8") > MAX_BYTES) {
		throw new Error("Stonly result exceeds 60 KiB. Reduce the page size or use a smaller guide.");
	}
	return value;
};

const storageTarget = (cognigy: any, config: IStorageConfig) => {
	const context = config.storeLocation === "context";
	const key = (context ? config.contextKey : config.inputKey)?.trim() || "stonly";
	const segments = key.split(".").map(segment => segment.trim());
	if (segments.some(segment => !segment || RESERVED.has(segment) || /[\[\]\u0000-\u001f]/.test(segment)) ||
		Buffer.byteLength(key) > 1024 || segments.length > 32) {
		throw new Error("Invalid Stonly storage path.");
	}
	const target = context ? cognigy.context : cognigy.input;
	if (!record(target)) {
		throw new Error("Stonly storage target is unavailable.");
	}
	let cursor = target;
	for (const segment of segments.slice(0, -1)) {
		if (!own(cursor, segment)) {
			break;
		}
		if (!record(cursor[segment])) {
			throw new Error("Stonly storage path conflicts with an existing value.");
		}
		cursor = cursor[segment];
	}
	return { target, context, segments, key: segments.join(".") };
};

/** Check the path before sending a request. */
export const validateStorage = (cognigy: any, config: IStorageConfig): void => {
	storageTarget(cognigy, config);
};

export const storeResult = (cognigy: any, config: IStorageConfig, value: unknown): void => {
	const { target, context, segments, key } = storageTarget(cognigy, config);
	const result = prepareResult(value);
	if (context) {
		cognigy.api.addToContext(key, result, "simple");
	} else {
		cognigy.api.addToInput(key, result);
	}
	// Keep the same-turn view in sync even if the SDK defers persistence.
	let cursor = target;
	const last = segments.pop() as string;
	for (const segment of segments) {
		if (!own(cursor, segment)) {
			cursor[segment] = {};
		}
		cursor = cursor[segment] as Record<string, unknown>;
	}
	cursor[last] = result;
};
