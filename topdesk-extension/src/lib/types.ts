export interface ITopdeskConnection {
	host: string;
	username: string;
	applicationToken: string;
	allowedDownloadOrigins?: string;
	allowedWebhookPaths?: string;
	requestTimeoutMs?: string | number;
}

export interface INormalizedTopdeskConnection {
	baseUrl: string;
	username: string;
	applicationToken: string;
	requestTimeoutMs: number;
}

export interface IStorageConfig {
	storeLocation: "input" | "context";
	inputKey: string;
	contextKey: string;
}
