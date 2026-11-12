import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { authFields, authFormFields, pickAuth } from "../../lib/authFields";
import { serializeZendeskError, zendeskRequest } from "../../lib/zendeskClient";
import { storeResult } from "../../lib/storage";
import { positiveInteger, requiredText } from "../../lib/validation";

export interface IRequestCallbackParams extends INodeFunctionBaseParams {
    config: {
        authMethod: string;
		oauthClientConnection: any;
		oauthTokenConnection: any;
		apiTokenConnection: any;
        phoneNumberId: string;
        requesterPhoneNumber: string;
        storeLocation: string;
        contextKey: string;
        inputKey: string;
    };
}
export const requestCallbackNode = createNodeDescriptor({
    type: "requestCallback",
    defaultLabel: {
		default: "Request Callback",
		deDE: "Rückruf beantragen",
		esES: "Solicitar una devolución de llamada"
	},
    summary: {
		default: "Creates a new callback request in Zendesk",
		deDE: "Erstellt eine Rückrufanfrage in Zendesk",
		esES: "Crea una nueva solicitud de devolución de llamada en Zendesk"
	},
    fields: [
        ...authFields,
        {
            key: "phoneNumberId",
            label: {
				default: "Phone Number ID",
				deDE: "Telefonnummer ID",
				esES: "ID del número de teléfono"
			},
            description: {
                default: "The ID of the phone number that should be used from Zendesk",
                deDE: "Die Identifikationsnummer der zu verwendenen Zendesk Telefonnummer",
                esES: "El ID del número de teléfono que se debe usar de Zendesk"
            },
            type: "cognigyText",
            params: {
                required: true
            }
        },
        {
            key: "requesterPhoneNumber",
            label: {
				default: "User Phone Number",
				deDE: "Telefonnummer der Nutzer:in",
				esES: "Número de teléfono de la usuaria"
			},
            type: "cognigyText",
            defaultValue: "+123456789",
            params: {
                required: true
            }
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
            defaultValue: "zendesk.callbackRequest",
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
            defaultValue: "zendesk.callbackRequest",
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
        { type: "field", key: "phoneNumberId" },
        { type: "field", key: "requesterPhoneNumber" },
        { type: "section", key: "storage" },
    ],
    appearance: {
        color: "#00363d"
    },
    function: async ({ cognigy, config }: IRequestCallbackParams) => {
        try {
            const data = await zendeskRequest(pickAuth(config), {
                method: "post",
                path: "/api/v2/channels/voice/callback_requests",
                data: {
                    callback_request: {
                        phone_number_id: positiveInteger(config.phoneNumberId, "Phone Number ID"),
                        requester_phone_number: requiredText(config.requesterPhoneNumber, "Requester Phone Number")
                    }
                }
            });

            storeResult(cognigy, config, data && data.callback_request ? data.callback_request : "Created");
        } catch (error) {
            storeResult(cognigy, config, serializeZendeskError(error));
        }
    }
});