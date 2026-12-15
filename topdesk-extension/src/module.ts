import { createExtension } from "@cognigy/extension-tools";

import { topdeskConnection } from "./connections/topdeskConnection";
import { topdeskKnowledgeConnector } from "./knowledge-connectors/topdeskKnowledgeConnector";
import { listIncidentAttachmentsNode, uploadIncidentAttachmentNode } from "./nodes/attachments/attachments";
import { checkConnectionNode, onConnectionFailed, onConnectionOk } from "./nodes/connection/checkConnection";
import {
	listCallTypesNode,
	listCategoriesNode,
	listClosureCodesNode,
	listEntryTypesNode,
	listImpactsNode,
	listPrioritiesNode,
	listProcessingStatusesNode,
	listSubcategoriesNode,
	listUrgenciesNode,
	lookupCallersNode,
	lookupOperatorGroupsNode,
	lookupOperatorsNode
} from "./nodes/discovery/discovery";
import { createIncidentNode, onIncidentCreated, onIncidentFailed } from "./nodes/incidents/createIncident";
import { getIncidentNode, onErrorIncident, onFoundIncident, onNotFoundIncident } from "./nodes/incidents/getIncident";
import { listProgressTrailNode } from "./nodes/incidents/progressTrail";
import { onErrorIncidents, onFoundIncidents, onNotFoundIncidents, searchIncidentsNode } from "./nodes/incidents/searchIncidents";
import { addIncidentActionNode, updateIncidentNode } from "./nodes/incidents/updateIncident";
import { triggerActionSequenceNode } from "./nodes/webhook/triggerActionSequence";

export default createExtension({
	nodes: [
		createIncidentNode,
		onIncidentCreated,
		onIncidentFailed,

		getIncidentNode,
		onFoundIncident,
		onNotFoundIncident,
		onErrorIncident,

		searchIncidentsNode,
		onFoundIncidents,
		onNotFoundIncidents,
		onErrorIncidents,

		updateIncidentNode,
		addIncidentActionNode,
		listProgressTrailNode,

		listIncidentAttachmentsNode,
		uploadIncidentAttachmentNode,

		listCallTypesNode,
		listEntryTypesNode,
		listCategoriesNode,
		listSubcategoriesNode,
		listImpactsNode,
		listUrgenciesNode,
		listPrioritiesNode,
		listProcessingStatusesNode,
		listClosureCodesNode,
		lookupOperatorGroupsNode,
		lookupOperatorsNode,
		lookupCallersNode,

		triggerActionSequenceNode,

		checkConnectionNode,
		onConnectionOk,
		onConnectionFailed
	],

	connections: [
		topdeskConnection
	],

	knowledge: [
		topdeskKnowledgeConnector
	],

	options: {
		label: "TOPdesk"
	}
});
