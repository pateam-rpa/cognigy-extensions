import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { authFields, authFormFields, pickAuth } from "../../lib/authFields";
import { serializeZendeskError, zendeskRequest } from "../../lib/zendeskClient";
import { storeResult } from "../../lib/storage";
import { parseJsonValue, positiveInteger } from "../../lib/validation";

export interface IUpdateTicketParams extends INodeFunctionBaseParams {
	config: {
		authMethod: string;
		oauthClientConnection: any;
		oauthTokenConnection: any;
		apiTokenConnection: any;
		ticketId: number;
		ticket: any;
		storeLocation: string;
		contextKey: string;
		inputKey: string;
	};
}
export const updateTicketNode = createNodeDescriptor({
	type: "updateTicket",
	defaultLabel: {
		default: "Update Ticket",
		deDE: "Bearbeite Ticket",
		esES: "Actualizar Ticket"
	},
    summary: {
        default: "Updates a given ticket in zendesk",
        deDE: "Bearbeitet ein bestimmtes Ticket in Zendesk",
        esES: "Actualiza un ticket determinado en Zendesk"
    },
	fields: [
		...authFields,
		{
			key: "ticketId",
			label: "Ticket ID",
			type: "cognigyText",
            description: {
                default: "The ID of the support ticket",
                deDE: "Die ID des Support Tickets",
                esES: "La identificación del ticket de soporte"
            },
			params: {
				required: true,
			},
		},
		{
			key: "ticket",
			label: {
				default: "Ticket Data",
				deDE: "Ticket Daten",
				esES: "Datos del ticket"
			},
			type: "json",
            description: {
                default: "The JSON of the ticket to update",
                deDE: "Die JSON Daten des zu bearbeitenden Tickets",
                esES: "La JSON del ticket a actualizar"
            },
			params: {
				required: true,
			},
			defaultValue: `{
	"ticket": {
		"comment": {
			"body": "Thanks for choosing Acme Jet Motors.",
				"public": true
		},
		"status": "solved"
	}
}
			`
		},
		{
			key: "storeLocation",
			type: "select",
			label: {
				default: "Where to store the result",
				deDE: "Wo das Ergebnis gespeichert werden soll",
				esES: "Dónde almacenar el resultado"
			},
			defaultValue: "input",
			params: {
				options: [
					{
						label: "Input",
						value: "input"
					},
					{
						label: "Context",
						value: "context"
					}
				],
				required: true
			},
		},
		{
			key: "inputKey",
			type: "cognigyText",
            label: {
                default: "Input Key to store Result",
                deDE: "Input Key zum Speichern des Ergebnisses",
                esES: "Input Key para almacenar el resultado"
            },
			defaultValue: "zendesk.updated",
			condition: {
				key: "storeLocation",
				value: "input",
			}
		},
		{
			key: "contextKey",
			type: "cognigyText",
            label: {
                default: "Context Key to store Result",
                deDE: "Context Key zum Speichern des Ergebnisses",
                esES: "Context Key para almacenar el resultado"
            },
			defaultValue: "zendesk.updated",
			condition: {
				key: "storeLocation",
				value: "context",
			}
		},
	],
	sections: [
		{
			key: "storage",
			label: {
				default: "Storage Option",
				deDE: "Speicheroption",
				esES: "Opción de almacenamiento"
			},
			defaultCollapsed: true,
			fields: [
				"storeLocation",
				"inputKey",
				"contextKey",
			]
		}
	],
	form: [
		...authFormFields,
		{ type: "field", key: "ticketId" },
		{ type: "field", key: "ticket" },
		{ type: "section", key: "storage" },
	],
	appearance: {
		color: "#00363d"
	},
	function: async ({ cognigy, config }: IUpdateTicketParams) => {
		try {
			const ticketId = positiveInteger(config.ticketId, "Ticket ID");
			const ticket = parseJsonValue(config.ticket, "Ticket Data");

			if (!ticket || typeof ticket !== "object" || Array.isArray(ticket)) {
				throw new Error("Ticket Data must be a JSON object, for example { \"ticket\": { ... } }.");
			}

			const data = await zendeskRequest(pickAuth(config), {
				method: "put",
				path: `/api/v2/tickets/${ticketId}`,
				data: ticket
			});

			storeResult(cognigy, config, data);
		} catch (error) {
			storeResult(cognigy, config, serializeZendeskError(error));
		}
	}
});