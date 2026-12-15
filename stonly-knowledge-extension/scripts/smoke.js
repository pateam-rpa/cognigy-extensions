"use strict";

const assert = require("assert");
const axios = require("axios");

const extensionModule = require("../build/module");
const extension = extensionModule.default || extensionModule;
const { deleteStaleSources, stonlyKnowledgeConnector } = require("../build/knowledge-connectors/stonlyKnowledgeConnector");
const { listGuidesInFolder, exportGuide, getStonlyBaseUrl, normalizeConnection } = require("../build/lib/stonlyClient");
const { integerInRange, optionalBoolean, requiredInteger } = require("../build/lib/validation");
const { chunkText, stripHtml, stripEmoji, hashContent, capJsonArray } = require("../build/lib/text");
const { buildStepChunks } = require("../build/lib/steps");
const { resolveGuideLanguage } = require("../build/lib/language");

if (!extension || !Array.isArray(extension.knowledge)) {
	throw new Error("Extension does not export a knowledge connector array.");
}

if (extension.knowledge.length !== 1) {
	throw new Error(`Expected exactly one knowledge connector, got ${extension.knowledge.length}.`);
}

if (!Array.isArray(extension.connections) || extension.connections.length !== 1) {
	throw new Error("Expected exactly one connection schema.");
}

const connector = extension.knowledge[0];
const connection = extension.connections[0];

if (connector.type !== "stonlyKnowledgeConnector") {
	throw new Error(`Unexpected connector type: ${connector.type}`);
}

if (connection.type !== "stonly-api-key") {
	throw new Error(`Unexpected connection type: ${connection.type}`);
}

if (connection.label !== "Stonly Knowledge API Key") {
	throw new Error(`Unexpected connection label: ${connection.label}`);
}

if (typeof connector.function !== "function") {
	throw new Error("Knowledge connector function is missing.");
}

const fieldKeys = connector.fields.map(field => field.key);

[
	"connection",
	"knowledgeSourcePrefix",
	"folderId",
	"internal",
	"teamId",
	"recursive",
	"guideStatus",
	"language",
	"version",
	"maxGuides",
	"maxChunkCharacters",
	"excludeGuideIds",
	"tags"
].forEach(key => {
	assert(fieldKeys.includes(key), `Connector is missing field '${key}'.`);
});

// Region lives on the "stonly-api-key" Connection (a plain text field, per
// Cognigy's Connections UI, which supports neither dropdowns nor
// descriptions/tooltips on any extension's connection fields), not on the
// connector itself.
const connectionFieldNames = connection.fields.map(field => field.fieldName);

assert.deepStrictEqual(connectionFieldNames, ["apiKey", "region"]);
assert(!fieldKeys.includes("region"), "Region should not be duplicated as a connector-level field.");

const internalField = connector.fields.find(field => field.key === "internal");

assert.strictEqual(internalField.type, "toggle", "Internal field must be a checkbox (toggle).");
assert.strictEqual(internalField.defaultValue, true);

// Found via real production failures: Cognigy's actual Knowledge Chunk text
// limit is 2000 characters, not the 3500 this used to default to. Every
// chunk that failed with the generic "Error while creating chunk" message
// was between 2000 and 3500 chars.
const maxChunkCharactersField = connector.fields.find(field => field.key === "maxChunkCharacters");

assert.strictEqual(maxChunkCharactersField.defaultValue, 2000, "Default chunk size must match Cognigy's real 2000-char limit.");
assert.strictEqual(maxChunkCharactersField.params.max, 2000, "Max allowed chunk size should not exceed Cognigy's real limit.");

const excludeGuideIdsField = connector.fields.find(field => field.key === "excludeGuideIds");

assert.strictEqual(excludeGuideIdsField.type, "chipInput", "Exclude Guide IDs field must accept a list of IDs.");
assert.deepStrictEqual(excludeGuideIdsField.defaultValue, []);

connector.fields.forEach(field => {
	assert.strictEqual(typeof field.label, "string", `Field '${field.key}' label must be a plain string.`);
});

// Cognigy rejected an upload with "Validation failed. Invalid value for field
// 'properties.knowledge[0].fields[N].description'" for a 243-char Language
// field description, while a 179-char description on another field uploaded
// fine. The exact limit isn't documented, so this guards well inside the
// known-safe zone rather than at the exact (unknown) cutoff.
const MAX_FIELD_DESCRIPTION_LENGTH = 180;

connector.fields.forEach(field => {
	if (typeof field.description === "string") {
		assert(
			field.description.length <= MAX_FIELD_DESCRIPTION_LENGTH,
			`Field '${field.key}' description is ${field.description.length} chars, over the ${MAX_FIELD_DESCRIPTION_LENGTH}-char safe limit. Cognigy has rejected extension uploads for descriptions this long.`
		);
	}
});

assert(!connector.sections || connector.sections.length === 0, "Connector should not define custom sections.");
assert(!connector.form || connector.form.length === 0, "Connector should not define custom form metadata.");

assert.throws(() => integerInRange("10x", "Maximum Guides Per Folder", 50, 1, 500), /Maximum Guides Per Folder must be an integer/);
assert.throws(() => optionalBoolean("maybe", true), /Boolean field must be true or false/);
assert.throws(() => requiredInteger("", "Folder ID"), /Folder ID is required/);

assert.strictEqual(getStonlyBaseUrl(), "https://public.stonly.com/api/v3");
assert.strictEqual(getStonlyBaseUrl("us"), "https://public.us.stonly.com/api/v3");

const normalizedConnection = normalizeConnection({
	apiKey: "test-api-key",
	region: "us"
});

assert.strictEqual(normalizedConnection.baseUrl, "https://public.us.stonly.com/api/v3");
assert.strictEqual(normalizedConnection.apiKey, "test-api-key");

assert.strictEqual(stripHtml("<p>Hello <b>world</b></p><p>Second paragraph</p>"), "Hello world \nSecond paragraph");

// Real production failures: Cognigy's generic "Error while creating chunk in
// source with id ..." correlated, in two independently reported guides, with
// an emoji somewhere in the payload - once in the chunk's body text
// (supplementary-plane pictographs like "🔋"), once in a metadata string
// field (a guide named "⚠️ Team updates", a BMP symbol + variation
// selector). Both must be stripped, from both stripHtml's output and
// wherever guide-authored strings (titles, choice labels, tags) are used.
assert.strictEqual(stripEmoji("🔋 Battery temperature"), "Battery temperature");
assert.strictEqual(stripEmoji("⚠️ Team updates"), "Team updates");
assert.strictEqual(stripEmoji("Normal text with º degree and — dash and 'curly' quotes"), "Normal text with º degree and — dash and 'curly' quotes");
assert.strictEqual(stripHtml("<p>🔋 Battery is at 80%</p>"), "Battery is at 80%");

// Real production failure: a step with dozens of outgoing choices produced a
// 3294-char outgoingChoices metadata field, which Cognigy rejected. capJsonArray
// must drop trailing entries until the JSON fits, rather than let an unusually
// branchy step block the whole guide's sync.
const manyChoices = Array.from({ length: 100 }, (_unused, i) => ({ choiceLabel: `Choice number ${i}`, targetStepId: i, targetType: "regular" }));
const { json: cappedJson, truncated: wasCapped } = capJsonArray(manyChoices, 200);

assert(wasCapped, "A 100-item array serialized well past the cap should be reported as truncated.");
assert(cappedJson.length <= 200, "Capped JSON must not exceed the requested max length.");
assert.deepStrictEqual(JSON.parse(cappedJson), manyChoices.slice(0, JSON.parse(cappedJson).length), "Capped JSON should keep a prefix of the original array.");

const { json: uncappedJson, truncated: wasUncapped } = capJsonArray([{ a: 1 }], 2000);

assert.strictEqual(wasUncapped, false, "An array that already fits should not be reported as truncated.");
assert.strictEqual(uncappedJson, JSON.stringify([{ a: 1 }]));

// Even a single item too large to fit must degrade to an empty array rather
// than exceed the cap or throw.
const { json: emptyJson, truncated: emptyTruncated } = capJsonArray([{ choiceLabel: "x".repeat(500) }], 50);

assert.strictEqual(emptyJson, "[]");
assert.strictEqual(emptyTruncated, true);
assert.deepStrictEqual(chunkText("a".repeat(10), 4), [
	"a".repeat(4),
	"a".repeat(4),
	"a".repeat(2)
]);
assert.strictEqual(hashContent("same"), hashContent("same"));
assert.notStrictEqual(hashContent("same"), hashContent("different"));

// Reported bug: a folder configured with language="en" 404s on guides whose
// entityLanguages only include a regional variant like "en-GB". Requesting a
// language a guide doesn't have must resolve to a variant it does have, or be
// omitted, never passed through unchanged into a request that will 404.
assert.strictEqual(resolveGuideLanguage("en", ["en-GB", "nl", "de", "fr", "it", "da", "es"]), "en-GB");
assert.strictEqual(resolveGuideLanguage("en", ["en"]), "en");
assert.strictEqual(resolveGuideLanguage("en", ["en", "en-GB"]), "en");
assert.strictEqual(resolveGuideLanguage("EN-gb", ["en-GB"]), "en-GB");
// Third real-world 404 report: Stonly's spec says omitting "language" falls
// back to the guide's default, but a live guide (3GopeKmCcf) 404'd with the
// parameter fully absent from the request (confirmed at the wire level). So
// whenever a guide's entityLanguages ARE known, omission is no longer treated
// as safe - resolveGuideLanguage must fall back to the guide's own first
// listed language instead of undefined, whether that's because the requested
// language wasn't offered at all, or because no language was requested.
assert.strictEqual(resolveGuideLanguage("en", ["de", "fr"]), "de");
assert.strictEqual(resolveGuideLanguage(undefined, ["en-GB", "nl"]), "en-GB");
// If entityLanguages is missing or empty on a /folder/guide item, there is
// truly no verified value to send, so the parameter is still omitted - this
// is the one remaining case where omission happens at all.
assert.strictEqual(resolveGuideLanguage("en", undefined), undefined);
assert.strictEqual(resolveGuideLanguage("en", []), undefined);

// A small decision-tree fixture: one root step branching into a regular step
// and an embedded-guide reference, mirroring the real Stonly export shape.
const assertStepChunksPreserveBranchesAndEmbeddedRefs = () => {
	const steps = [
		{
			content: "<p>Root body</p>",
			id: 1,
			nextSteps: [
				{ choiceLabel: "Branch A", id: 2 },
				{ choiceLabel: "Branch B (embedded)", id: 3 }
			],
			tags: [],
			title: "Root",
			type: "regular"
		},
		{
			content: "<p>Branch A body</p>",
			id: 2,
			nextSteps: [],
			tags: [],
			title: "Branch A",
			type: "regular"
		},
		{
			content: "embedded-guide-id",
			id: 3,
			meta: {
				embeddedGuideId: "embedded-guide-id"
			},
			nextSteps: [],
			tags: [],
			title: "Branch B (embedded)",
			type: "embeddedContent"
		}
	];

	const chunks = buildStepChunks(steps, 3500);

	// Only the two "regular" steps become chunks; the embeddedContent step is
	// resolved into metadata on its parent instead of becoming its own chunk.
	assert.strictEqual(chunks.length, 2);
	assert.strictEqual(chunks[0].stepId, 1);
	assert.deepStrictEqual(chunks[0].outgoingChoices, [
		{ choiceLabel: "Branch A", targetStepId: 2, targetType: "regular" },
		{ choiceLabel: "Branch B (embedded)", targetStepId: 3, targetType: "embeddedContent" }
	]);
	assert.deepStrictEqual(chunks[0].relatedGuides, [
		{ choiceLabel: "Branch B (embedded)", embeddedGuideId: "embedded-guide-id" }
	]);
	assert.strictEqual(chunks[1].stepId, 2);
	assert.deepStrictEqual(chunks[1].incomingChoices, [
		{ choiceLabel: "Branch A", fromStepId: 1 }
	]);
};

assertStepChunksPreserveBranchesAndEmbeddedRefs();

// Reproduces the second real-world failure directly at the buildStepChunks
// level: a step titled with an emoji, and a choice label with an emoji, must
// come out clean in stepTitle/outgoingChoices/incomingChoices/stepTags,
// since those flow straight into Knowledge Chunk metadata.
const assertStepChunksStripEmojiFromTitlesAndChoiceLabels = () => {
	const steps = [
		{
			content: "<p>Body text</p>",
			id: 1,
			nextSteps: [
				{ choiceLabel: "🔧 Fix it", id: 2 }
			],
			tags: ["📌 pinned"],
			title: "⚠️ Team updates",
			type: "regular"
		},
		{
			content: "<p>More body text</p>",
			id: 2,
			nextSteps: [],
			tags: [],
			title: "Next step",
			type: "regular"
		}
	];

	const chunks = buildStepChunks(steps, 3500);

	assert.strictEqual(chunks[0].stepTitle, "Team updates");
	assert.strictEqual(chunks[0].outgoingChoices[0].choiceLabel, "Fix it");
	assert.strictEqual(chunks[0].stepTags[0], "pinned");
	assert.strictEqual(chunks[1].incomingChoices[0].choiceLabel, "Fix it");
	assert(!chunks[0].text.includes("⚠️"), "Chunk text should not contain the emoji from the title.");
};

assertStepChunksStripEmojiFromTitlesAndChoiceLabels();

const assertScopedStaleDeletion = async () => {
	const deletedSourceIds = [];

	await deleteStaleSources({
		deleteKnowledgeSource: async ({ knowledgeSourceId }) => {
			deletedSourceIds.push(knowledgeSourceId);
		}
	}, [
		{
			externalIdentifier: "keep-id",
			knowledgeSourceId: "keep",
			name: "Stonly [folder 10]: Root/keep"
		},
		{
			externalIdentifier: "stale-id",
			knowledgeSourceId: "delete",
			name: "Stonly [folder 10]: Root/stale"
		},
		{
			externalIdentifier: "other-folder-id",
			knowledgeSourceId: "other-folder",
			name: "Stonly [folder 99]: Root/other"
		},
		{
			externalIdentifier: "other-prefix-id",
			knowledgeSourceId: "other-prefix",
			name: "OtherPrefix [folder 10]: Root/other"
		}
	], new Set(["keep-id"]), "Stonly", 10);

	assert.deepStrictEqual(deletedSourceIds, ["delete"]);
};

const withAxiosAdapter = async (adapter, callback) => {
	const originalAdapter = axios.defaults.adapter;

	axios.defaults.adapter = adapter;

	try {
		await callback();
	} finally {
		axios.defaults.adapter = originalAdapter;
	}
};

const assertGuideListPaginationAndExport = async () => {
	const requests = [];

	await withAxiosAdapter(async config => {
		requests.push(config);

		if (config.url.endsWith("/folder/guide")) {
			const page = config.params.page;

			if (page === 0) {
				return {
					config,
					data: {
						existsNext: true,
						items: [
							{ entityId: "guide-1", entityName: "Guide One", entityStatus: "published" }
						]
					},
					headers: {},
					status: 200,
					statusText: "OK"
				};
			}

			return {
				config,
				data: {
					existsNext: false,
					items: [
						{ entityId: "guide-2", entityName: "Guide Two", entityStatus: "published" }
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step 1",
						type: "regular"
					},
					{
						content: "embedded-guide-id",
						id: 2,
						nextSteps: [],
						tags: [],
						title: "Embedded",
						type: "embeddedContent"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const testConnection = {
			apiKey: "test-api-key",
			region: "eu"
		};

		const firstPage = await listGuidesInFolder(testConnection, { folderId: 10, limit: 100, page: 0 });
		const secondPage = await listGuidesInFolder(testConnection, { folderId: 10, limit: 100, page: 1 });

		assert.strictEqual(firstPage.existsNext, true);
		assert.strictEqual(secondPage.existsNext, false);

		const steps = await exportGuide(testConnection, { contentId: "guide-1", version: "last_published_version" });

		assert.strictEqual(steps.length, 2);
		assert.strictEqual(steps.find(step => step.type === "regular").content, "<p>Body text</p>");
	});

	assert.strictEqual(requests.length, 3);
	assert(requests.every(config => config.auth.password === "test-api-key"));
};

const assertLanguageMismatchDoesNotFailTheRun = async () => {
	const exportRequests = [];

	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{
							entityFolder: {
								id: 457725,
								name: "Account"
							},
							entityId: "3GopeKmCcf",
							entityLanguages: ["en-GB", "nl", "de", "fr", "it", "da", "es"],
							entityName: "How can I use my charging credit?",
							entityStatus: "published"
						}
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			exportRequests.push(config.params);

			// A real Stonly 404 would be returned here if "language" did not match
			// one of the guide's entityLanguages; simulate that so the test only
			// passes if the connector actually resolved the language beforehand.
			if (config.params.language && config.params.language !== "en-GB") {
				return {
					config,
					data: {
						message: "Language not found",
						status: 404
					},
					headers: {},
					status: 404,
					statusText: "Not Found"
				};
			}

			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step 1",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const createdChunks = [];

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async chunk => {
					createdChunks.push(chunk);
				},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async () => ({ knowledgeSourceId: "src-1" })
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				folderId: "457725",
				internal: false,
				language: "en"
			},
			sources: []
		});

		assert.strictEqual(exportRequests.length, 1);
		assert.strictEqual(exportRequests[0].language, "en-GB");
		assert.strictEqual(createdChunks.length, 1);
		assert.strictEqual(createdChunks[0].data.language, "en-GB");
		assert.strictEqual(createdChunks[0].data.visibility, "public");
	});
};

// Second real-world 404 report: the language-mismatch fix above did not
// prevent a recurrence of "Language not found" on the same guide. Root cause:
// resolveGuideLanguage used to forward the configured language unchanged when
// a guide's entityLanguages was missing/empty, on the assumption an older API
// response might omit it - but that assumption reintroduces exactly the bug
// being fixed if entityLanguages is ever absent for any reason. This test
// pins down that when entityLanguages is missing, the language parameter must
// be omitted entirely (never forwarded unverified), and that the run
// completes successfully rather than 404ing.
const assertMissingEntityLanguagesOmitsLanguageParam = async () => {
	const exportRequests = [];

	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{
							entityFolder: {
								id: 457725,
								name: "Account"
							},
							entityId: "3GopeKmCcf",
							entityName: "How can I use my charging credit?",
							entityStatus: "published"
							// entityLanguages intentionally omitted.
						}
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			exportRequests.push(config.params);

			// Any non-empty "language" param here means the fix regressed: fail the
			// same way the real Stonly API did.
			if (config.params.language) {
				return {
					config,
					data: {
						message: "Language not found",
						status: 404
					},
					headers: {},
					status: 404,
					statusText: "Not Found"
				};
			}

			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step 1",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const createdChunks = [];

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async chunk => {
					createdChunks.push(chunk);
				},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async () => ({ knowledgeSourceId: "src-1" })
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				folderId: "457725",
				internal: false,
				language: "en"
			},
			sources: []
		});

		assert.strictEqual(exportRequests.length, 1);
		assert.strictEqual(exportRequests[0].language, undefined);
		assert.strictEqual(createdChunks.length, 1);
		assert.strictEqual(createdChunks[0].data.language, undefined);
	});
};

// Third real-world 404 report on the SAME guide (3GopeKmCcf), after both the
// 0.5.1 and 0.5.3 fixes had shipped. The error context added in 0.5.3 showed
// "Requested language: '(none)'. Resolved language sent: '(omitted)'." with
// the guide's entityLanguages fully populated - i.e. no language was
// configured at all, entityLanguages WAS known, resolveGuideLanguage
// (correctly, by its old logic) omitted the parameter, and Stonly still
// 404'd with the parameter completely absent from the request. This
// contradicts Stonly's own OpenAPI spec ("If omitted, the default language is
// used"). This test locks in the only fallback that has actually been
// confirmed to work in production: whenever a guide's entityLanguages are
// known, always send one of them explicitly (the first/default one, if
// nothing else matches) - never omit the parameter and hope.
const assertNoRequestedLanguageStillSendsAnExplicitLanguage = async () => {
	const exportRequests = [];

	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{
							entityFolder: {
								id: 457725,
								name: "Account"
							},
							entityId: "3GopeKmCcf",
							entityLanguages: ["en-GB", "nl", "de", "fr", "it", "da", "es"],
							entityName: "How can I use my charging credit?",
							entityStatus: "published"
						}
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			exportRequests.push(config.params);

			// Reproduce the real Stonly behavior: a request with "language" omitted
			// 404s for this guide, only an explicit, verified value succeeds.
			if (!config.params.language) {
				return {
					config,
					data: {
						message: "Language not found",
						status: 404
					},
					headers: {},
					status: 404,
					statusText: "Not Found"
				};
			}

			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step 1",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const createdChunks = [];

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async chunk => {
					createdChunks.push(chunk);
				},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async () => ({ knowledgeSourceId: "src-1" })
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				folderId: "457725",
				internal: false
				// language intentionally not configured - reproduces the report.
			},
			sources: []
		});

		assert.strictEqual(exportRequests.length, 1);
		assert.strictEqual(exportRequests[0].language, "en-GB");
		assert.strictEqual(createdChunks.length, 1);
		assert.strictEqual(createdChunks[0].data.language, "en-GB");
	});
};

// Real production report: Cognigy's own error for a failed chunk upload
// ("Error while creating chunk in source with id ...") carries no detail
// about why - not the guide, not the step, not the size of anything. This
// test locks in that createKnowledgeChunk failures get enriched with the
// guide name/contentId, the specific step, the chunk's text length, and each
// metadata field's length, so a real failure is self-diagnosing.
const assertChunkCreationErrorIsEnrichedWithDiagnostics = async () => {
	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{
							entityFolder: {
								id: 457718,
								name: "Everything about charging"
							},
							entityId: "big-guide-id",
							entityLanguages: ["en-GB"],
							entityName: "Everything about charging",
							entityStatus: "published"
						}
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			return {
				config,
				data: [
					{
						content: "<p>Some step content</p>",
						id: 55,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Overview",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		let thrownError;

		try {
			await stonlyKnowledgeConnector.function({
				api: {
					createKnowledgeChunk: async () => {
						throw new Error("Error while creating chunk in source with id \"6a8824db653367c48d22cc1c\"");
					},
					deleteKnowledgeSource: async () => {},
					upsertKnowledgeSource: async () => ({ knowledgeSourceId: "src-big" })
				},
				config: {
					connection: {
						apiKey: "test-api-key",
						region: "eu"
					},
					folderId: "457718",
					internal: false
				},
				sources: []
			});
		} catch (error) {
			thrownError = error;
		}

		assert(thrownError, "Expected createKnowledgeChunk failure to propagate.");
		assert(thrownError.message.includes("Everything about charging"), "Error should name the guide.");
		assert(thrownError.message.includes("Overview"), "Error should name the step.");
		assert(thrownError.message.includes("stepId: 55"), "Error should include the step ID.");
		assert(/Text length: \d+ chars/.test(thrownError.message), "Error should include the chunk's text length.");
		assert(thrownError.message.includes("Metadata field lengths:"), "Error should include metadata field lengths.");
	});
};

// Second real-world 404-adjacent report: a guide literally named "⚠️ Team
// updates" (contentId BERlqBK9rn) failed chunk creation even though the
// failing step's own text had no emoji at all - only the guide name did.
// This end-to-end test reproduces that exactly: the emoji must not survive
// into the Knowledge Source name or the chunk's guideName metadata.
const assertGuideNameEmojiIsStrippedEndToEnd = async () => {
	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{
							entityFolder: {
								id: 457718,
								name: "Everything about charging"
							},
							entityId: "BERlqBK9rn",
							entityLanguages: ["en"],
							entityName: "⚠️ Team updates",
							entityStatus: "published"
						}
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			return {
				config,
				data: [
					{
						content: "<p>Body text with no emoji at all.</p>",
						id: 2940638,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Team updates to start your shift",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const createdChunks = [];
		let capturedSourceName;

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async chunk => {
					createdChunks.push(chunk);
				},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async params => {
					capturedSourceName = params.name;
					return { knowledgeSourceId: "src-emoji" };
				}
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				folderId: "457718",
				internal: true
			},
			sources: []
		});

		assert(!capturedSourceName.includes("⚠"), "Knowledge Source name should not contain the emoji.");
		assert.strictEqual(createdChunks.length, 1);
		assert.strictEqual(createdChunks[0].data.guideName, "Team updates");
	});
};

// Real production behavior gap: a single guide failing chunk creation used to
// throw immediately and abort the whole run, so every guide after it in
// Stonly's listing order never even got attempted - looking like the sync is
// "stuck" on one guide even though the rest of the folder is fine. This test
// has three guides: the first succeeds, the second fails chunk creation, the
// third must still be attempted and succeed, and the run must end by throwing
// ONE combined error naming the failed guide - not silently swallowing it,
// and not blocking guides after it.
const assertOneGuideFailureDoesNotBlockOthersInTheSameRun = async () => {
	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{ entityId: "guide-ok-1", entityLanguages: ["en"], entityName: "First guide", entityStatus: "published" },
						{ entityId: "guide-bad", entityLanguages: ["en"], entityName: "Problem guide", entityStatus: "published" },
						{ entityId: "guide-ok-2", entityLanguages: ["en"], entityName: "Third guide", entityStatus: "published" }
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const syncedGuideIds = [];
		let thrownError;

		try {
			await stonlyKnowledgeConnector.function({
				api: {
					createKnowledgeChunk: async () => {},
					deleteKnowledgeSource: async () => {},
					upsertKnowledgeSource: async params => {
						if (params.externalIdentifier === "guide-bad") {
							throw new Error("Error while creating chunk in source with id \"deadbeefdeadbeefdeadbeef\"");
						}

						syncedGuideIds.push(params.externalIdentifier);
						return { knowledgeSourceId: `src-${params.externalIdentifier}` };
					}
				},
				config: {
					connection: {
						apiKey: "test-api-key",
						region: "eu"
					},
					folderId: "457718",
					internal: true
				},
				sources: []
			});
		} catch (error) {
			thrownError = error;
		}

		assert.deepStrictEqual(syncedGuideIds, ["guide-ok-1", "guide-ok-2"], "Guides before and after the failing one should still sync.");
		assert(thrownError, "Expected the run to still surface a combined failure.");
		assert(thrownError.message.includes("1 of 3 guide(s)"), "Error should summarize how many guides failed out of the total.");
		assert(thrownError.message.includes("Problem guide"), "Error should name the specific guide that failed.");
		assert(thrownError.message.includes("other guides in this folder still synced successfully"), "Error should make clear other guides were not blocked.");
	});
};

// Real request: the user found a guide (P4bQVDHt8O) with 161+ steps that
// would consume disproportionate Knowledge Chunk quota, and wanted a way to
// skip it entirely rather than importing it. This confirms excludeGuideIds
// is filtered out before the guide is ever exported (no wasted API call) and
// that other guides in the same folder are unaffected.
const assertExcludedGuideIdsAreSkippedEntirely = async () => {
	const exportedContentIds = [];

	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{ entityId: "keep-1", entityLanguages: ["en"], entityName: "Keep 1", entityStatus: "published" },
						{ entityId: "P4bQVDHt8O", entityLanguages: ["en"], entityName: "Huge guide", entityStatus: "published" },
						{ entityId: "keep-2", entityLanguages: ["en"], entityName: "Keep 2", entityStatus: "published" }
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			exportedContentIds.push(config.params.contentId);

			return {
				config,
				data: [
					{
						content: "<p>Body text</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: [],
						tags: [],
						title: "Step",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const syncedGuideIds = [];

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async () => {},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async params => {
					syncedGuideIds.push(params.externalIdentifier);
					return { knowledgeSourceId: `src-${params.externalIdentifier}` };
				}
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				excludeGuideIds: ["P4bQVDHt8O"],
				folderId: "457718",
				internal: true
			},
			sources: []
		});

		assert(!exportedContentIds.includes("P4bQVDHt8O"), "Excluded guide should never even be exported.");
		assert.deepStrictEqual(syncedGuideIds, ["keep-1", "keep-2"], "Other guides should still sync unaffected.");
	});
};

// Real production failure, reported even after the 2000-char text limit fix:
// guide P4bQVDHt8O (161 steps) had a step branching into dozens of choices,
// producing a 3294-char outgoingChoices metadata field that Cognigy rejected
// with the same generic "Error while creating chunk" message - text length
// was a modest 1114 chars, so this is a genuinely different failure mode
// (oversized metadata, not oversized text) than the ones already fixed. This
// end-to-end test reproduces a step with 80 outgoing choices and confirms the
// resulting outgoingChoices metadata field stays under the cap and the chunk
// still gets created rather than the whole guide failing.
const assertManyOutgoingChoicesAreCappedNotFailed = async () => {
	const manyNextSteps = Array.from({ length: 80 }, (_unused, i) => ({ choiceLabel: `Choice number ${i} of many`, id: i + 2 }));

	await withAxiosAdapter(async config => {
		if (config.url.endsWith("/folder/guide")) {
			return {
				config,
				data: {
					existsNext: false,
					items: [
						{ entityId: "P4bQVDHt8O", entityLanguages: ["en"], entityName: "Unlocking the CCS connector", entityStatus: "published" }
					]
				},
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		if (config.url.endsWith("/guide/export")) {
			return {
				config,
				data: [
					{
						content: "<p>How to unlock the CCS connector body text.</p>",
						id: 1,
						isFirstStep: true,
						nextSteps: manyNextSteps,
						tags: [],
						title: "How to unlock the CCS connector",
						type: "regular"
					}
				],
				headers: {},
				status: 200,
				statusText: "OK"
			};
		}

		throw new Error(`Unexpected request URL: ${config.url}`);
	}, async () => {
		const createdChunks = [];

		await stonlyKnowledgeConnector.function({
			api: {
				createKnowledgeChunk: async chunk => {
					createdChunks.push(chunk);
				},
				deleteKnowledgeSource: async () => {},
				upsertKnowledgeSource: async () => ({ knowledgeSourceId: "src-huge" })
			},
			config: {
				connection: {
					apiKey: "test-api-key",
					region: "eu"
				},
				folderId: "362821",
				internal: false
			},
			sources: []
		});

		assert.strictEqual(createdChunks.length, 1, "The chunk should still be created despite the branchy step.");
		assert(createdChunks[0].data.outgoingChoices.length <= 2000, "outgoingChoices metadata must be capped.");
		assert.strictEqual(createdChunks[0].data.outgoingChoicesTruncated, true, "Truncation should be flagged in metadata.");
	});
};

// assertGuideListPaginationAndExport, assertLanguageMismatchDoesNotFailTheRun,
// assertMissingEntityLanguagesOmitsLanguageParam,
// assertNoRequestedLanguageStillSendsAnExplicitLanguage,
// assertChunkCreationErrorIsEnrichedWithDiagnostics,
// assertGuideNameEmojiIsStrippedEndToEnd,
// assertOneGuideFailureDoesNotBlockOthersInTheSameRun,
// assertExcludedGuideIdsAreSkippedEntirely, and
// assertManyOutgoingChoicesAreCappedNotFailed all mutate the shared
// global axios.defaults.adapter via withAxiosAdapter, so they must run
// sequentially, not concurrently, or they clobber each other's mocked
// responses mid-flight. assertScopedStaleDeletion never touches axios, so it
// is safe to run alongside them.
const runSmokeChecks = async () => {
	await Promise.all([
		assertScopedStaleDeletion(),
		(async () => {
			await assertGuideListPaginationAndExport();
			await assertLanguageMismatchDoesNotFailTheRun();
			await assertMissingEntityLanguagesOmitsLanguageParam();
			await assertNoRequestedLanguageStillSendsAnExplicitLanguage();
			await assertChunkCreationErrorIsEnrichedWithDiagnostics();
			await assertGuideNameEmojiIsStrippedEndToEnd();
			await assertOneGuideFailureDoesNotBlockOthersInTheSameRun();
			await assertExcludedGuideIdsAreSkippedEntirely();
			await assertManyOutgoingChoicesAreCappedNotFailed();
		})()
	]);
};

runSmokeChecks()
	.then(() => {
		console.log("Smoke check passed.");
	})
	.catch(error => {
		console.error(error);
		process.exit(1);
	});
