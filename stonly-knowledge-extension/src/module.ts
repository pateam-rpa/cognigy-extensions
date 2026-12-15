import { createExtension } from "@cognigy/extension-tools";

import { stonlyApiKeyConnection } from "./connections/stonlyApiKeyConnection";
import { stonlyKnowledgeConnector } from "./knowledge-connectors/stonlyKnowledgeConnector";

export default createExtension({
	nodes: [],

	knowledge: [
		stonlyKnowledgeConnector
	],

	connections: [
		stonlyApiKeyConnection
	],

	options: {
		label: "Stonly Knowledge"
	}
});
