import { createExtension } from "@cognigy/extension-tools";

import { stonlyApiKeyConnection } from "./connections/stonlyApiKeyConnection";
import { stonlyKnowledgeConnector } from "./knowledge-connectors/stonlyKnowledgeConnector";
import { listGuidesInFolderNode } from "./nodes/folder/listGuidesInFolder";
import { exportGuideNode } from "./nodes/guide/exportGuide";

export default createExtension({
	nodes: [
		listGuidesInFolderNode,
		exportGuideNode
	],

	connections: [
		stonlyApiKeyConnection
	],

	knowledge: [
		stonlyKnowledgeConnector
	],

	options: {
		label: "Stonly"
	}
});
