import { createExtension } from "@cognigy/extension-tools";
import {
	zendeskApiTokenConnection,
	zendeskOAuthClientConnection,
	zendeskOAuthTokenConnection
} from "./connections/zendeskConnections";
import { zendeskChatConnection } from "./connections/zendeskChatConnection";
import { zendeskChatAccountKeyConnection } from "./connections/zendeskChatAccountKeyConnection";
import { checkLiveAgentAvailabilityNode, onAgentAvailable, onNoAgentAvailable } from "./nodes/liveChat/checkLiveAgentAvailability";
import { startLiveChatNode } from "./nodes/liveChat/startLiveChat";
import { getCategoriesNode } from "./nodes/helpCenter/getCategories";
import { onErrorArticles, onFoundArticles, onNotFoundArticles, searchArticlesNode } from "./nodes/helpCenter/searchArticles";
import { createTicketNode } from "./nodes/support/createTicket";
import { getTicketNode, onErrorTicket, onFoundTicket, onNotFoundTicket } from "./nodes/support/getTicket";
import { updateTicketNode } from "./nodes/support/updateTicket";
import { getPhoneNumbersNode } from "./nodes/talk/getPhoneNumbers";
import { requestCallbackNode } from "./nodes/talk/requestCallback";

export default createExtension({
	nodes: [
		createTicketNode,

		getTicketNode,
		onFoundTicket,
		onNotFoundTicket,
		onErrorTicket,

		updateTicketNode,

		searchArticlesNode,
		onFoundArticles,
		onNotFoundArticles,
		onErrorArticles,

		getCategoriesNode,

		checkLiveAgentAvailabilityNode,
		onAgentAvailable,
		onNoAgentAvailable,

		startLiveChatNode,

		getPhoneNumbersNode,
		requestCallbackNode
	],

	connections: [
		zendeskOAuthClientConnection,
		zendeskOAuthTokenConnection,
		zendeskApiTokenConnection,
		zendeskChatConnection,
		zendeskChatAccountKeyConnection
	],

	options: {
		label: "Zendesk OAuth"
	}
});
