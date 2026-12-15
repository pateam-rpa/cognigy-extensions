import { createNodeDescriptor, INodeFunctionBaseParams } from "@cognigy/extension-tools";
import { parseJsonObject } from "../../lib/json";
import { connectionField, lockedMiniNodeConstraints, miniNodeAppearance, selectField, setChildNode, textField, TOPDESK_COLOR } from "../../lib/nodeFields";
import { prepareResult, storageFields, storageSection, storeResult, validateStorage } from "../../lib/storage";
import {
	createDeadline,
	serializeTopdeskError,
	TAS_API,
	toTopdeskHtml,
	topdeskRequestWithStatus
} from "../../lib/topdeskClient";
import { IStorageConfig, ITopdeskConnection } from "../../lib/types";
import { optionalBoolean, optionalText } from "../../lib/validation";
import { normalizeLookupResult } from "../discovery/discovery";
import { BRIEF_DESCRIPTION_MAX, classificationField, hasIncidentIdentity, isNonemptyString, isRecord, nameRef, UUID_PATTERN } from "./shared";

export { BRIEF_DESCRIPTION_MAX } from "./shared";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DYNAMIC_NAME_MAX = 109;
const INHERITED_FIELDS = ["caller", "callerLookup", "callType", "impact", "urgency", "priority", "object", "location", "branch"];

export interface IIncidentInput {
	callerEmail?: string;
	briefDescription?: string;
	mainIncident?: string;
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

interface ICreateIncidentConfig extends IStorageConfig, Omit<IIncidentInput, "additionalFields"> {
	connection: ITopdeskConnection;
	dryRun?: boolean;
	operatorGroup?: string;
	additionalFields?: unknown;
	unregisteredCallerFallback?: boolean;
	timeoutMs?: unknown;
}

interface ICreateIncidentParams extends INodeFunctionBaseParams {
	config: ICreateIncidentConfig;
	childConfigs: any[];
}

const mainReference = (input: IIncidentInput): { id: string } | { number: string } | undefined => {
	const reference = isNonemptyString(input.mainIncident) ? input.mainIncident.trim() : undefined;
	if (reference) {
		return UUID_PATTERN.test(reference) ? { id: reference } : { number: reference };
	}
	const raw = input.additionalFields?.mainIncident;
	if (!isRecord(raw) || Object.keys(raw).length !== 1) {
		return undefined;
	}
	if (isNonemptyString(raw.id) && UUID_PATTERN.test(raw.id.trim())) {
		return { id: raw.id.trim() };
	}
	return isNonemptyString(raw.number) ? { number: raw.number.trim() } : undefined;
};

/** Returns a list of validation errors (empty = valid). */
export const validateIncidentInput = (input: IIncidentInput): string[] => {
	const errors: string[] = [];
	const brief = (input.briefDescription || "").trim();
	const partial = optionalText(input.status) === "partial";

	if (!partial && !brief) {
		errors.push("Brief Description is required.");
	}

	if (brief.length > BRIEF_DESCRIPTION_MAX) {
		errors.push(`Brief Description is longer than ${BRIEF_DESCRIPTION_MAX} characters (${brief.length}).`);
	}

	if ((optionalText(input.externalNumber) || "").length > 60) {
		errors.push("External Number must be at most 60 characters.");
	}

	if (partial) {
		if (!mainReference(input)) {
			errors.push("Partial incidents require a Main Incident number or UUID.");
		}
		const inherited = INHERITED_FIELDS.filter(key => optionalText(input[key]) || input.additionalFields?.[key] != null);
		if (inherited.length) {
			errors.push(`Partial incidents inherit these fields from the main incident. Remove ${inherited.join(", ")}.`);
		}
	} else {
		if (!EMAIL_PATTERN.test((input.callerEmail || "").trim())) {
			errors.push("Caller Email is not a valid email address.");
		}
		if (optionalText(input.mainIncident) || input.additionalFields?.mainIncident != null) {
			errors.push("Main Incident is only valid for a partial incident.");
		}
	}

	return errors;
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
	const email = optionalText(input.callerEmail) || "";
	const status = optionalText(input.status) || "firstLine";
	const partial = status === "partial";

	const payload = dropEmpty({
		...(input.additionalFields || {}),
		status,
		mainIncident: partial ? mainReference(input) : undefined,
		caller: useUnregisteredCaller ? { email, dynamicName: email.slice(0, DYNAMIC_NAME_MAX) } : undefined,
		callerLookup: useUnregisteredCaller ? undefined : { email },
		briefDescription: optionalText(input.briefDescription),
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
	if (partial) {
		INHERITED_FIELDS.forEach(key => delete payload[key]);
	}
	return payload;
};

/** Exact (case-insensitive) name match in GET /incidents/operatorgroups/lookup. A UUID is used as is. */
export const resolveOperatorGroupId = async (
	connection: ITopdeskConnection,
	nameOrId: string,
	timeoutMs: unknown,
	deadline = createDeadline()
): Promise<string> => {
	if (UUID_PATTERN.test(nameOrId)) {
		return nameOrId;
	}

	const response = await topdeskRequestWithStatus(connection, {
		method: "GET",
		path: `${TAS_API}/incidents/operatorgroups/lookup`,
		params: {
			name: nameOrId,
			archived: false
		},
		timeoutMs,
		deadline
	});
	const { items } = normalizeLookupResult(response.data, response.status);
	const matches = items.filter(item => isNonemptyString(item.name) && item.name.trim().toLowerCase() === nameOrId.trim().toLowerCase());

	if (matches.length !== 1) {
		throw new Error("Expected exactly one TOPdesk operator group with this name.");
	}

	return String(matches[0].id);
};

/** Only the known callerLookup no-match fixture is safe to retry. Unknown/localized errors require review. */
export const isCallerError = (error: any): boolean => {
	const response = error && error.response;
	if (response?.status !== 400) {
		return false;
	}
	const entries = Array.isArray(response.data) ? response.data : [response.data];
	return entries.length === 1 && isRecord(entries[0]) && entries[0].errorCode == null &&
		entries[0].message === "No caller found for callerLookup";
};

const toInput = (config: ICreateIncidentConfig): IIncidentInput => ({
	callerEmail: String(config.callerEmail || ""),
	mainIncident: config.mainIncident,
	briefDescription: String(config.briefDescription || ""),
	request: config.request,
	action: config.action,
	actionInvisibleForCaller: optionalBoolean(config.actionInvisibleForCaller, false),
	status: optionalText(config.status),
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
	const deadline = createDeadline();
	let input: IIncidentInput;
	let dryRun: boolean;
	let fallbackEnabled: boolean;

	try {
		input = toInput(config);
		dryRun = optionalBoolean(config.dryRun, false);
		fallbackEnabled = optionalBoolean(config.unregisteredCallerFallback, true);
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

	if (dryRun) {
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
	let postAttempted = false;

	try {
		const operatorGroupId = operatorGroupName ? await resolveOperatorGroupId(config.connection, operatorGroupName, config.timeoutMs, deadline) : undefined;
		const send = (useUnregisteredCaller: boolean) => {
			const data = buildIncidentPayload(input, operatorGroupId, useUnregisteredCaller);
			postAttempted = false;
			return topdeskRequestWithStatus(config.connection, {
				method: "POST",
				path: `${TAS_API}/incidents`,
				data,
				timeoutMs: config.timeoutMs,
				onDispatch: () => {
					postAttempted = true;
					callerFallbackUsed = useUnregisteredCaller;
				},
				deadline
			});
		};
		let response;

		try {
			response = await send(false);
		} catch (error) {
			if (input.status === "partial" || !fallbackEnabled || !isCallerError(error)) {
				throw error;
			}

			response = await send(true);
		}

		const incident = response.data;
		if (response.status !== 201 || !hasIncidentIdentity(incident)) {
			throw new Error("Incident creation was not confirmed. Check TOPdesk before retrying.");
		}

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
		const failure = serializeTopdeskError(error);
		const status = failure.error.status;
		const unconfirmed = postAttempted && (typeof status !== "number" || status < 400 || status === 408 || status >= 500);
		return {
			created: false,
			result: {
				dryRun: false,
				created: false,
				callerFallbackUsed,
				...(unconfirmed ? { unconfirmed: true, externalNumber: optionalText(input.externalNumber) } : {}),
				...failure
			}
		};
	}
};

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
		textField("mainIncident", "Main Incident", "For partials, enter the main incident number or UUID. The caller, call type, priority, impact and urgency are inherited.", false, undefined, { key: "status", value: "partial" }),
		textField("callerEmail", "Caller Email", "Required except for partials, which inherit the caller from the main incident."),
		textField("briefDescription", "Brief Description", `Up to ${BRIEF_DESCRIPTION_MAX} characters. Required except for partials.`),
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
		textField("externalNumber", "External Number", "Optional reference for reconciliation, up to 60 characters."),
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
			description: { default: "Retry once only on the recognized caller lookup no-match response. Never retries partial incidents." }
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
			fields: ["status", "mainIncident", "callerEmail", "briefDescription", "request", "action", "actionInvisibleForCaller"]
		},
		{
			key: "classification",
			label: { default: "Classification" },
			defaultCollapsed: true,
			fields: ["entryType", "callType", "category", "subcategory", "impact", "urgency", "priority", "processingStatus", "operatorGroup", "externalNumber"]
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
		validateStorage(cognigy, config);
		const outcome = await createIncident(config);
		let created = outcome.created;
		let result: unknown;
		try {
			result = prepareResult(outcome.result, outcome.result.created === true);
		} catch (error) {
			created = false;
			result = prepareResult({ created: false, ...serializeTopdeskError(error) });
		}
		setChildNode(cognigy.api, childConfigs, created ? "onIncidentCreated" : "onIncidentFailed");
		storeResult(cognigy, config, result);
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
