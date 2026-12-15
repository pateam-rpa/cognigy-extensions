export interface IStonlyConnection {
	apiKey: string;
	region?: string;
	baseUrl?: string;
	requestTimeoutMs?: string | number;
}

export interface INormalizedStonlyConnection {
	apiKey: string;
	region: string;
	baseUrl: string;
	requestTimeoutMs: number;
}

export interface IStonlyErrorBody {
	status?: number;
	message?: string;
}

export interface IStonlyGuideFolder {
	id?: number;
	name?: string;
}

export interface IStonlyGuideItem {
	entityId: string;
	entityName?: string;
	entityStatus?: string;
	entityLanguages?: string[];
	entityFolder?: IStonlyGuideFolder;
}

export interface IStonlyGuideListResponse {
	items?: IStonlyGuideItem[];
	itemsCounter?: number;
	existsNext?: boolean;
}

export interface IStonlyExportedNextStep {
	choiceLabel?: string;
	id?: number;
}

export interface IStonlyExportedStepMeta {
	embeddedStepId?: number;
	embeddedGuideId?: string;
}

export interface IStonlyExportedStep {
	id: number;
	title?: string;
	isFirstStep?: boolean;
	content?: string;
	type: string;
	nextSteps?: IStonlyExportedNextStep[];
	tags?: string[];
	meta?: IStonlyExportedStepMeta;
}

export type StonlyGuideVisibility = "internal" | "public";
