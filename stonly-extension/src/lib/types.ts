export interface IStonlyConnection {
	apiKey: string;
	region?: string;
	baseUrl?: string;
	requestTimeoutMs?: string;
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

export interface IStonlyErrorBody {
	status?: number;
	message?: string;
}
