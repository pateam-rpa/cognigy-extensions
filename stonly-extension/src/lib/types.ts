export interface IStonlyConnection {
	apiKey: string;
	region?: string;
	requestTimeoutMs?: string | number;
}

export interface INormalizedStonlyConnection {
	apiKey: string;
	region: string;
	baseUrl: string;
	requestTimeoutMs: number;
}

export interface IStorageConfig {
	storeLocation: "input" | "context";
	inputKey: string;
	contextKey: string;
}

export interface IStonlyGuideItem {
	entityId: string;
	entityName?: string;
	entityStatus?: string;
	entityLanguages?: string[];
	entityFolder?: {
		id?: number;
		name?: string;
	};
}

export interface IStonlyGuideListResponse {
	items: IStonlyGuideItem[];
	itemsCounter?: number;
	existsNext: boolean;
}

export interface IStonlyExportedStep {
	id: number;
	title?: string;
	isFirstStep?: boolean;
	content?: string;
	type: string;
	nextSteps?: Array<{
		choiceLabel?: string;
		id?: number;
	}>;
	tags?: string[];
	meta?: {
		embeddedStepId?: number;
		embeddedGuideId?: string;
	};
}

export type StonlyGuideVisibility = "internal" | "public";
