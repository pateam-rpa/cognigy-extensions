import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { authFields, authFormFields, pickAuth } from "../../lib/authFields";
import { serializeZendeskError, zendeskRequest } from "../../lib/zendeskClient";
import { storeResult } from "../../lib/storage";

export interface IGetCategoriesParams extends INodeFunctionBaseParams {
    config: {
        authMethod: string;
		oauthClientConnection: any;
		oauthTokenConnection: any;
		apiTokenConnection: any;
        storeLocation: string;
        contextKey: string;
        inputKey: string;
    };
}
export const getCategoriesNode = createNodeDescriptor({
    type: "getCategories",
    defaultLabel: {
		default: "Get Categories",
		deDE: "Erhalte Kategorien",
		esES: "Obtener categorías"
	},
    summary: {
        default: "Retrieves all categories of the Help Center",
        deDE: "Erhalte alle Kategorien des Help Centers",
        esES: "Recupera todas las categorías del centro de ayuda"
    },
    fields: [
        ...authFields,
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
            defaultValue: "zendesk.categories",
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
            defaultValue: "zendesk.categories",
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
        { type: "section", key: "storage" },
    ],
    appearance: {
        color: "#00363d"
    },
    function: async ({ cognigy, config }: IGetCategoriesParams) => {
        try {
            const data = await zendeskRequest(pickAuth(config), {
                method: "get",
                path: "/api/v2/help_center/categories"
            });

            storeResult(cognigy, config, data && data.categories);
        } catch (error) {
            storeResult(cognigy, config, serializeZendeskError(error));
        }
    }
});