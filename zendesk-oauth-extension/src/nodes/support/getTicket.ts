import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { authFields, authFormFields, pickAuth } from "../../lib/authFields";
import { isHttpStatus, serializeZendeskError, zendeskRequest } from "../../lib/zendeskClient";
import { routeToChild, storeResult } from "../../lib/storage";
import { positiveInteger } from "../../lib/validation";

export interface IGetTicketParams extends INodeFunctionBaseParams {
	config: {
		authMethod: string;
		oauthClientConnection: any;
		oauthTokenConnection: any;
		apiTokenConnection: any;
		ticketId: number;
		storeLocation: string;
		contextKey: string;
		inputKey: string;
	};
}
export const getTicketNode = createNodeDescriptor({
	type: "getTicket",
	defaultLabel: {
		default: "Get Ticket",
		deDE: "Erhalte Ticket",
		esES: "Obtener Ticket"
	},
	summary: {
		default: "Retrieves the information about a given ticket",
		deDE: "Erhält alle Infos über ein bestimmtes Ticket",
		esES: "Recupera la información sobre un ticket determinado"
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
			defaultValue: "zendesk.ticket",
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
			defaultValue: "zendesk.ticket",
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
		{ type: "section", key: "storage" },
	],
	appearance: {
		color: "#00363d"
	},
	dependencies: {
		children: [
			"onFoundTicket",
			"onNotFoundTicket",
			"onErrorTicket"
		]
	},
	function: async ({ cognigy, config, childConfigs }: IGetTicketParams) => {
		try {
			const ticketId = positiveInteger(config.ticketId, "Ticket ID");
			const data = await zendeskRequest(pickAuth(config), {
				method: "get",
				path: `/api/v2/tickets/${ticketId}`
			});

			storeResult(cognigy, config, data && data.ticket);
			routeToChild(cognigy, childConfigs, "onFoundTicket");
		} catch (error) {
			storeResult(cognigy, config, serializeZendeskError(error));
			routeToChild(cognigy, childConfigs, isHttpStatus(error, 404) ? "onNotFoundTicket" : "onErrorTicket");
		}
	}
});

export const onFoundTicket = createNodeDescriptor({
	type: "onFoundTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Found",
		deDE: "Ticket gefunden",
		esES: "Encontre"
	},
	constraints: {
        editable: false,
        deletable: false,
        creatable: false,
        movable: false,
        placement: {
            predecessor: {
                whitelist: []
            }
        }
    },
	appearance: {
		color: "#61d188",
		textColor: "white",
		variant: "mini"
	}
});

export const onNotFoundTicket = createNodeDescriptor({
	type: "onNotFoundTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Not Found",
		deDE: "Kein Ticket gefunden",
		esES: "Nada Encontrado"
	},
	constraints: {
        editable: false,
        deletable: false,
        creatable: false,
        movable: false,
        placement: {
            predecessor: {
                whitelist: []
            }
        }
    },
	appearance: {
		color: "#61d188",
		textColor: "white",
		variant: "mini"
	}
});

export const onErrorTicket = createNodeDescriptor({
	type: "onErrorTicket",
	parentType: "getTicket",
	defaultLabel: {
		default: "On Error",
		deDE: "Bei Fehler",
		esES: "En caso de error"
	},
	constraints: {
		editable: false,
		deletable: false,
		creatable: false,
		movable: false,
		placement: {
			predecessor: {
				whitelist: []
			}
		}
	},
	appearance: {
		color: "#d9534f",
		textColor: "white",
		variant: "mini"
	}
});

