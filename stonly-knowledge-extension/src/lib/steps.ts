import { chunkText, stripEmoji, stripHtml } from "./text";
import { IStonlyExportedStep } from "./types";

// Only "regular" steps reliably hold guide body text as HTML. Every other step
// type repurposes the "content" field for non-text data (e.g. embedded guide
// IDs, form config), so importing them as knowledge text would be misleading.
const TEXTUAL_STEP_TYPES = ["regular"];

export interface IOutgoingChoice {
	choiceLabel: string;
	targetStepId: number;
	targetType: string;
}

export interface IIncomingChoice {
	choiceLabel: string;
	fromStepId: number;
}

export interface IRelatedGuideReference {
	choiceLabel: string;
	embeddedGuideId: string;
}

export interface IStepChunk {
	stepId: number;
	stepTitle: string;
	stepChunkIndex: number;
	stepChunkCount: number;
	text: string;
	stepTags: string[];
	outgoingChoices: IOutgoingChoice[];
	incomingChoices: IIncomingChoice[];
	relatedGuides: IRelatedGuideReference[];
}

const isTextualStep = (step: IStonlyExportedStep): boolean => {
	return TEXTUAL_STEP_TYPES.indexOf(step.type) !== -1 && !!step.content;
};

const resolveEmbeddedGuideId = (step: IStonlyExportedStep): string | undefined => {
	if (step.meta && step.meta.embeddedGuideId) {
		return step.meta.embeddedGuideId;
	}

	return step.type === "embeddedContent" ? step.content : undefined;
};

const buildIncomingChoiceMap = (steps: IStonlyExportedStep[]): Map<number, IIncomingChoice[]> => {
	const incoming = new Map<number, IIncomingChoice[]>();

	for (const step of steps) {
		for (const nextStep of step.nextSteps || []) {
			if (nextStep.id === undefined) {
				continue;
			}

			const entries = incoming.get(nextStep.id) || [];

			entries.push({
				choiceLabel: stripEmoji(nextStep.choiceLabel || ""),
				fromStepId: step.id
			});
			incoming.set(nextStep.id, entries);
		}
	}

	return incoming;
};

const buildOutgoingChoices = (
	step: IStonlyExportedStep,
	stepsById: Map<number, IStonlyExportedStep>
): IOutgoingChoice[] => {
	const outgoing: IOutgoingChoice[] = [];

	for (const nextStep of step.nextSteps || []) {
		if (nextStep.id === undefined) {
			continue;
		}

		const targetStep = stepsById.get(nextStep.id);

		outgoing.push({
			choiceLabel: stripEmoji(nextStep.choiceLabel || ""),
			targetStepId: nextStep.id,
			targetType: (targetStep && targetStep.type) || "unknown"
		});
	}

	return outgoing;
};

const buildRelatedGuides = (outgoingChoices: IOutgoingChoice[], stepsById: Map<number, IStonlyExportedStep>): IRelatedGuideReference[] => {
	const related: IRelatedGuideReference[] = [];

	for (const choice of outgoingChoices) {
		if (choice.targetType !== "embeddedContent") {
			continue;
		}

		const targetStep = stepsById.get(choice.targetStepId);
		const embeddedGuideId = targetStep && resolveEmbeddedGuideId(targetStep);

		if (embeddedGuideId) {
			related.push({
				choiceLabel: choice.choiceLabel,
				embeddedGuideId
			});
		}
	}

	return related;
};

// Builds one chunk group per textual ("regular") step, instead of flattening the
// whole guide into a single document. Stonly guides are frequently decision
// trees (one step branches into several mutually-exclusive next steps), so
// concatenating steps in raw export-array order would make unrelated branches
// read like one continuous linear procedure. Each step keeps its own incoming
// choice(s) (how a reader/bot got here), outgoing choice(s) (where it can go
// next), and any embedded-guide references reachable from it, so the branching
// structure survives into Knowledge Chunk metadata instead of being lost.
export const buildStepChunks = (steps: IStonlyExportedStep[], maxChunkCharacters: number): IStepChunk[] => {
	const stepsById = new Map<number, IStonlyExportedStep>();

	for (const step of steps) {
		stepsById.set(step.id, step);
	}

	const incomingChoiceMap = buildIncomingChoiceMap(steps);
	const chunks: IStepChunk[] = [];

	for (const step of steps) {
		if (!isTextualStep(step)) {
			continue;
		}

		const bodyText = stripHtml(step.content as string);

		if (!bodyText) {
			continue;
		}

		const stepTitle = stripEmoji(step.title || "");
		const fullText = stepTitle ? `${stepTitle}\n\n${bodyText}` : bodyText;
		const textChunks = chunkText(fullText, maxChunkCharacters);
		const outgoingChoices = buildOutgoingChoices(step, stepsById);
		const incomingChoices = incomingChoiceMap.get(step.id) || [];
		const relatedGuides = buildRelatedGuides(outgoingChoices, stepsById);

		textChunks.forEach((text: string, stepChunkIndex: number) => {
			chunks.push({
				incomingChoices,
				outgoingChoices,
				relatedGuides,
				stepChunkCount: textChunks.length,
				stepChunkIndex,
				stepId: step.id,
				stepTags: (step.tags || []).map(tag => stripEmoji(tag)),
				stepTitle,
				text
			});
		});
	}

	return chunks;
};

export const getTextualSteps = (steps: IStonlyExportedStep[]): IStonlyExportedStep[] => {
	return steps.filter(isTextualStep);
};
