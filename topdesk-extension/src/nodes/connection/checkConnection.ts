import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../lib/storage";
import { createDeadline, serializeTopdeskError, TAS_API, topdeskRequestWithStatus } from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { isNonemptyString, isRecord } from "../incidents/shared";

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
		validateStorage(cognigy, config);
		let result: { ok: boolean };
		try {
			const response = await topdeskRequestWithStatus(config.connection, {
				method: "GET",
				path: `${TAS_API}/version`,
				deadline: createDeadline(),
				timeoutMs: config.timeoutMs
			});
			if (response.status !== 200 || !isRecord(response.data) || !isNonemptyString(response.data.version)) {
				throw new Error("Expected a TOPdesk version response.");
			}

			result = prepareResult({ ok: true, statusCode: response.status, version: response.data.version });
		} catch (error) {
			result = prepareResult({ ok: false, ...serializeTopdeskError(error) });
		}
		setChildNode(cognigy.api, childConfigs, result.ok ? "onConnectionOk" : "onConnectionFailed");
		storeResult(cognigy, config, result);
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
