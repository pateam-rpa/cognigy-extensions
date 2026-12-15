import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { storageFields, storageSection, storeResult } from "../../lib/storage";
import { serializeTopdeskError, TAS_API, topdeskRequestWithStatus } from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";

interface ICheckConnectionConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	timeoutMs?: unknown;
}

interface ICheckConnectionParams extends INodeFunctionBaseParams {
	config: ICheckConnectionConfig;
	childConfigs: any[];
}

/** Read-only check of host and credentials: GET /tas/api/version. Creates nothing in TOPdesk. */
export const checkConnectionNode = createNodeDescriptor({
	type: "checkConnection",
	defaultLabel: {
		default: "Check Connection"
	},
	summary: {
		default: "Read-only test of the TOPdesk host and credentials."
	},
	fields: [
		connectionField,
		textField("timeoutMs", "Timeout (ms)", "1000 to 15000.", false, "8000"),
		...storageFields("topdesk.connectionCheck")
	],
	sections: [
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "field", key: "timeoutMs" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: TOPDESK_COLOR
	},
	dependencies: {
		children: [
			"onConnectionOk",
			"onConnectionFailed"
		]
	},
	function: async ({ cognigy, config, childConfigs }: ICheckConnectionParams) => {
		try {
			const response = await topdeskRequestWithStatus<any>(config.connection, {
				method: "GET",
				path: `${TAS_API}/version`,
				timeoutMs: config.timeoutMs
			});
			const version = response.data && typeof response.data === "object" ? response.data.version : response.data;

			setChildNode(cognigy.api, childConfigs, "onConnectionOk");
			storeResult(cognigy, config, { ok: true, statusCode: response.status, version });
		} catch (error) {
			setChildNode(cognigy.api, childConfigs, "onConnectionFailed");
			storeResult(cognigy, config, { ok: false, ...serializeTopdeskError(error) });
		}
	}
});

export const onConnectionOk = createNodeDescriptor({
	type: "onConnectionOk",
	parentType: "checkConnection",
	defaultLabel: {
		default: "On OK"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onConnectionFailed = createNodeDescriptor({
	type: "onConnectionFailed",
	parentType: "checkConnection",
	defaultLabel: {
		default: "On Failed"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
