import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { parseJsonObject } from "../../lib/json";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, selectField, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { storageFields, storageSection, storeResult } from "../../lib/storage";
import {
	serializeTopdeskError,
	TAS_API,
	toTopdeskHtml,
	topdeskErrorText,
	topdeskRequest,
	topdeskRequestWithStatus
} from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { optionalText } from "../../lib/validation";

export const BRIEF_DESCRIPTION_MAX = 80;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DYNAMIC_NAME_MAX = 109;

export interface IIncidentInput {
	callerEmail: string;
	briefDescription: string;
	request?: string;
	action?: string;
	actionInvisibleForCaller?: boolean;
	status?: string;
	entryType?: string;
	callType?: string;
	category?: string;
	subcategory?: string;
	impact?: string;
	urgency?: string;
	priority?: string;
	processingStatus?: string;
	externalNumber?: string;
	additionalFields?: Record<string, unknown>;
}

interface ICreateIncidentConfig extends IStorageConfig {
	connection: ITopdeskConnection;
	dryRun?: boolean;
	callerEmail: string;
	briefDescription: string;
	request?: string;
	action?: string;
	actionInvisibleForCaller?: boolean;
	status?: string;
	entryType?: string;
	callType?: string;
	category?: string;
	subcategory?: string;
	impact?: string;
	urgency?: string;
	priority?: string;
	processingStatus?: string;
	operatorGroup?: string;
	externalNumber?: string;
	additionalFields?: unknown;
	unregisteredCallerFallback?: boolean;
	timeoutMs?: unknown;
}

interface ICreateIncidentParams extends INodeFunctionBaseParams {
	config: ICreateIncidentConfig;
	childConfigs: any[];
}

/** Returns a list of validation errors (empty = valid). */
export const validateIncidentInput = (input: IIncidentInput): string[] => {
	const errors: string[] = [];
	const brief = (input.briefDescription || "").trim();

	if (!brief) {
		errors.push("Brief Description is required.");
	}

	if (brief.length > BRIEF_DESCRIPTION_MAX) {
		errors.push(`Brief Description is longer than ${BRIEF_DESCRIPTION_MAX} characters (${brief.length}).`);
	}

	if (!EMAIL_PATTERN.test((input.callerEmail || "").trim())) {
		errors.push("Caller Email is not a valid email address.");
	}

	return errors;
};

const nameRef = (value: unknown): { name: string } | { id: string } | undefined => {
	const text = optionalText(value);

	if (!text) {
		return undefined;
	}

	return UUID_PATTERN.test(text) ? { id: text } : { name: text };
};

const dropEmpty = (value: Record<string, unknown>): Record<string, unknown> => {
	const result: Record<string, unknown> = {};

	Object.keys(value).forEach((key: string) => {
		const item = value[key];

		if (item === undefined || item === null || (typeof item === "string" && item.trim() === "")) {
			return;
		}

		result[key] = item;
	});

	return result;
};

/**
 * Body for POST /tas/api/incidents.
 * Classification values are sent as { name } (or { id } when a UUID is given).
 * operatorGroupId must already be resolved, because TOPdesk only accepts { id } there.
 * useUnregisteredCaller sends caller { email, dynamicName } instead of callerLookup.
 */
export const buildIncidentPayload = (
	input: IIncidentInput,
	operatorGroupId: string | undefined,
	useUnregisteredCaller = false
): Record<string, unknown> => {
	const email = input.callerEmail.trim();

	return dropEmpty({
		...(input.additionalFields || {}),
		status: optionalText(input.status) || "firstLine",
		...(useUnregisteredCaller
			? { caller: { email, dynamicName: email.slice(0, DYNAMIC_NAME_MAX) } }
			: { callerLookup: { email } }),
		briefDescription: input.briefDescription.trim(),
		request: optionalText(input.request) ? toTopdeskHtml(input.request) : undefined,
		action: optionalText(input.action) ? toTopdeskHtml(input.action) : undefined,
		actionInvisibleForCaller: optionalText(input.action) && input.actionInvisibleForCaller ? true : undefined,
		entryType: nameRef(input.entryType),
		callType: nameRef(input.callType),
		category: nameRef(input.category),
		subcategory: nameRef(input.subcategory),
		impact: nameRef(input.impact),
		urgency: nameRef(input.urgency),
		priority: nameRef(input.priority),
		processingStatus: nameRef(input.processingStatus),
		operatorGroup: operatorGroupId ? { id: operatorGroupId } : undefined,
		externalNumber: optionalText(input.externalNumber)
	});
};

/** Exact (case-insensitive) name match in GET /incidents/operatorgroups/lookup. A UUID is used as is. */
export const resolveOperatorGroupId = async (
	connection: ITopdeskConnection,
	nameOrId: string,
	timeoutMs: unknown
): Promise<string> => {
	if (UUID_PATTERN.test(nameOrId)) {
		return nameOrId;
	}

	const body = await topdeskRequest<any>(connection, {
		method: "GET",
		path: `${TAS_API}/incidents/operatorgroups/lookup`,
		params: {
			name: nameOrId,
			archived: false
		},
		timeoutMs
	});
	const results: any[] = Array.isArray(body) ? body : (body && Array.isArray(body.results) ? body.results : []);
	const match = results.find((item: any) => String(item && item.name || "").trim().toLowerCase() === nameOrId.trim().toLowerCase());

	if (!match || !match.id) {
		throw new Error(`Operator group "${nameOrId}" was not found in TOPdesk.`);
	}

	return String(match.id);
};

/** True when a 400/404 response is about the caller lookup (then the unregistered-caller fallback may help). */
export const isCallerError = (error: any): boolean => {
	const response = error && error.response;
	const status = response && response.status;

	return (status === 400 || status === 404) && /caller/i.test(topdeskErrorText(response.data) || "");
};

const toInput = (config: ICreateIncidentConfig): IIncidentInput => ({
	callerEmail: String(config.callerEmail || ""),
	briefDescription: String(config.briefDescription || ""),
	request: config.request,
	action: config.action,
	actionInvisibleForCaller: config.actionInvisibleForCaller === true,
	status: config.status,
	entryType: config.entryType,
	callType: config.callType,
	category: config.category,
	subcategory: config.subcategory,
	impact: config.impact,
	urgency: config.urgency,
	priority: config.priority,
	processingStatus: config.processingStatus,
	externalNumber: config.externalNumber,
	additionalFields: parseJsonObject(config.additionalFields, "Additional Fields")
});

export const createIncident = async (config: ICreateIncidentConfig): Promise<{ created: boolean; result: Record<string, unknown> }> => {
	let input: IIncidentInput;

	try {
		input = toInput(config);
	} catch (error) {
		return { created: false, result: { created: false, ...serializeTopdeskError(error) } };
	}

	const validationErrors = validateIncidentInput(input);

	if (validationErrors.length > 0) {
		return {
			created: false,
			result: {
				created: false,
				validationErrors,
				error: { message: validationErrors.join(" ") }
			}
		};
	}

	const operatorGroupName = optionalText(config.operatorGroup);

	if (config.dryRun === true) {
		return {
			created: true,
			result: {
				dryRun: true,
				created: false,
				request: {
					method: "POST",
					path: `${TAS_API}/incidents`,
					body: buildIncidentPayload(input, operatorGroupName && UUID_PATTERN.test(operatorGroupName) ? operatorGroupName : undefined)
				},
				operatorGroupLookup: operatorGroupName && !UUID_PATTERN.test(operatorGroupName) ? operatorGroupName : undefined
			}
		};
	}

	let callerFallbackUsed = false;

	try {
		const operatorGroupId = operatorGroupName ? await resolveOperatorGroupId(config.connection, operatorGroupName, config.timeoutMs) : undefined;
		const send = (useUnregisteredCaller: boolean) => topdeskRequestWithStatus<any>(config.connection, {
			method: "POST",
			path: `${TAS_API}/incidents`,
			data: buildIncidentPayload(input, operatorGroupId, useUnregisteredCaller),
			timeoutMs: config.timeoutMs
		});
		let response;

		try {
			response = await send(false);
		} catch (error) {
			if (config.unregisteredCallerFallback === false || !isCallerError(error)) {
				throw error;
			}

			callerFallbackUsed = true;
			response = await send(true);
		}

		const incident = response.data || {};

		return {
			created: true,
			result: {
				dryRun: false,
				created: true,
				statusCode: response.status,
				id: incident.id,
				number: incident.number,
				callerFallbackUsed,
				incident
			}
		};
	} catch (error) {
		return {
			created: false,
			result: {
				dryRun: false,
				created: false,
				callerFallbackUsed,
				...serializeTopdeskError(error)
			}
		};
	}
};

const classificationField = (key: string, label: string) => textField(
	key,
	label,
	"Optional. Name as shown in TOPdesk, or its ID."
);

export const createIncidentNode = createNodeDescriptor({
	type: "createIncident",
	defaultLabel: {
		default: "Create Incident"
	},
	summary: {
		default: "Creates a TOPdesk incident."
	},
	fields: [
		connectionField,
		textField("callerEmail", "Caller Email", "Email address of the caller. TOPdesk matches it to a person with the Caller flag.", true),
		textField("briefDescription", "Brief Description", `Short summary, at most ${BRIEF_DESCRIPTION_MAX} characters.`, true),
		{
			key: "request",
			label: { default: "Request" },
			type: "cognigyText",
			description: { default: "The caller's request. Line breaks are kept." }
		},
		{
			key: "action",
			label: { default: "Action" },
			type: "cognigyText",
			description: { default: "Optional first action, for example a chat transcript or bot summary." }
		},
		{
			key: "actionInvisibleForCaller",
			label: { default: "Action Invisible For Caller" },
			type: "toggle",
			defaultValue: false
		},
		selectField("status", "Status", "firstLine", [
			{ label: "First line", value: "firstLine" },
			{ label: "Second line", value: "secondLine" },
			{ label: "Partial", value: "partial" }
		]),
		classificationField("entryType", "Entry Type"),
		classificationField("callType", "Call Type"),
		classificationField("category", "Category"),
		classificationField("subcategory", "Subcategory"),
		classificationField("impact", "Impact"),
		classificationField("urgency", "Urgency"),
		classificationField("priority", "Priority"),
		classificationField("processingStatus", "Processing Status"),
		textField("operatorGroup", "Operator Group", "Optional. Operator group name (looked up) or ID."),
		textField("externalNumber", "External Number", "Optional reference to the conversation or another system."),
		{
			key: "additionalFields",
			label: { default: "Additional Fields" },
			type: "json",
			defaultValue: "{}",
			description: { default: "Optional extra Incident API fields, for example optionalFields1. The fields above take precedence." }
		},
		{
			key: "unregisteredCallerFallback",
			label: { default: "Unregistered Caller Fallback" },
			type: "toggle",
			defaultValue: true,
			description: { default: "If the email is not a known caller, retry once with an unregistered caller using that email." }
		},
		{
			key: "dryRun",
			label: { default: "Dry Run" },
			type: "toggle",
			defaultValue: false,
			description: { default: "Build and store the request without sending it to TOPdesk." }
		},
		textField("timeoutMs", "Timeout (ms)", "Per request, 1000 to 15000.", false, "8000"),
		...storageFields("topdesk.incident")
	],
	sections: [
		{
			key: "ticket",
			label: { default: "Incident" },
			defaultCollapsed: false,
			fields: ["callerEmail", "briefDescription", "request", "action", "actionInvisibleForCaller"]
		},
		{
			key: "classification",
			label: { default: "Classification" },
			defaultCollapsed: true,
			fields: ["status", "entryType", "callType", "category", "subcategory", "impact", "urgency", "priority", "processingStatus", "operatorGroup", "externalNumber"]
		},
		{
			key: "advanced",
			label: { default: "Advanced" },
			defaultCollapsed: true,
			fields: ["additionalFields", "unregisteredCallerFallback", "dryRun", "timeoutMs"]
		},
		storageSection
	],
	form: [
		{ type: "field", key: "connection" },
		{ type: "section", key: "ticket" },
		{ type: "section", key: "classification" },
		{ type: "section", key: "advanced" },
		{ type: "section", key: "storage" }
	],
	appearance: {
		color: TOPDESK_COLOR
	},
	dependencies: {
		children: [
			"onIncidentCreated",
			"onIncidentFailed"
		]
	},
	function: async ({ cognigy, config, childConfigs }: ICreateIncidentParams) => {
		const outcome = await createIncident(config);

		setChildNode(cognigy.api, childConfigs, outcome.created ? "onIncidentCreated" : "onIncidentFailed");
		storeResult(cognigy, config, outcome.result);
	}
});

export const onIncidentCreated = createNodeDescriptor({
	type: "onIncidentCreated",
	parentType: "createIncident",
	defaultLabel: {
		default: "On Created"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});

export const onIncidentFailed = createNodeDescriptor({
	type: "onIncidentFailed",
	parentType: "createIncident",
	defaultLabel: {
		default: "On Failed"
	},
	constraints: lockedMiniNodeConstraints,
	appearance: miniNodeAppearance
});
