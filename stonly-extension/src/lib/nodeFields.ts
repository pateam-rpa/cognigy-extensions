export const STONLY_COLOR = "#5551ff";

export const connectionField = {
	key: "connection",
	label: {
		default: "Stonly Connection"
	},
	type: "connection",
	params: {
		connectionType: "stonly-api-key",
		required: true
	}
};

export const textField = (
	key: string,
	label: string,
	description?: string,
	required = false,
	defaultValue?: string,
	condition?: Record<string, unknown>
): any => {
	const field: any = {
		key,
		label: {
			default: label
		},
		type: "cognigyText"
	};

	if (defaultValue !== undefined) {
		field.defaultValue = defaultValue;
	}

	if (description) {
		field.description = {
			default: description
		};
	}

	if (condition) {
		field.condition = condition;
	}

	if (required) {
		field.params = {
			required: true
		};
	}

	return field;
};

export const booleanSelectField = (
	key: string,
	label: string,
	defaultValue = "",
	description?: string
): any => {
	const field: any = {
		key,
		label: {
			default: label
		},
		type: "select",
		defaultValue,
		params: {
			options: [
				{
					label: "empty",
					value: ""
				},
				{
					label: "true",
					value: "true"
				},
				{
					label: "false",
					value: "false"
				}
			]
		}
	};

	if (description) {
		field.description = {
			default: description
		};
	}

	return field;
};

export const selectField = (
	key: string,
	label: string,
	defaultValue: string,
	options: Array<{ label: string; value: string }>,
	description?: string,
	required = false
): any => {
	const field: any = {
		key,
		label: {
			default: label
		},
		type: "select",
		defaultValue,
		params: {
			options,
			required
		}
	};

	if (description) {
		field.description = {
			default: description
		};
	}

	return field;
};
