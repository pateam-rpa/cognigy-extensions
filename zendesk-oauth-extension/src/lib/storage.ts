import { IStorageConfig } from "./types";

const getStorageKey = (config: IStorageConfig): string => {
	const key = config.storeLocation === "context" ? config.contextKey : config.inputKey;
	return key || "zendesk";
};

const setDottedPath = (target: any, key: string, value: unknown): void => {
	if (!target || typeof target !== "object") {
		return;
	}

	const segments = key.split(".").map(segment => segment.trim()).filter(Boolean);

	if (segments.length === 0) {
		return;
	}

	const lastSegment = segments.pop() as string;
	let cursor = target;

	for (const segment of segments) {
		if (!cursor[segment] || typeof cursor[segment] !== "object" || Array.isArray(cursor[segment])) {
			cursor[segment] = {};
		}

		cursor = cursor[segment];
	}

	cursor[lastSegment] = value;
};

/**
 * Stores a result where the node is configured to, and also updates the live
 * input/context object so later nodes in the same execution see it.
 */
export const storeResult = (cognigy: any, config: IStorageConfig, value: unknown): void => {
	const storageKey = getStorageKey(config);

	if (config.storeLocation === "context") {
		setDottedPath(cognigy.context, storageKey, value);
		cognigy.api.addToContext(storageKey, value, "simple");
		return;
	}

	setDottedPath(cognigy.input, storageKey, value);
	cognigy.api.addToInput(storageKey, value);
};

export const routeToChild = (cognigy: any, childConfigs: any[], childType: string): void => {
	const child = (childConfigs || []).find(config => config.type === childType);

	if (child) {
		cognigy.api.setNextNode(child.id);
	}
};
