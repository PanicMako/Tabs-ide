import type { UserInputQuestion } from "@tabs/contracts";
import { projectInlineReviewComments } from "./reviewCommentContext";

const noAttachments = new Set<string>();
const displacedAnswerSeparator = "\n\n";

export interface PendingUserInputDraftAnswer {
  selectedOptionLabel?: string;
  selectedOptionValue?: string;
  customAnswer?: string;
}

export interface PendingUserInputProgress {
  questionIndex: number;
  activeQuestion: UserInputQuestion | null;
  activeDraft: PendingUserInputDraftAnswer | undefined;
  selectedOptionLabel: string | undefined;
  customAnswer: string;
  resolvedAnswer: string | null;
  usingCustomAnswer: boolean;
  answeredQuestionCount: number;
  isLastQuestion: boolean;
  isComplete: boolean;
  canAdvance: boolean;
}

function normalizeDraftAnswer(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function carryDisplacedCustomAnswerIntoPrompt(
  prompt: string,
  customAnswer: string | undefined,
): string {
  const answer = normalizeDraftAnswer(customAnswer);
  if (answer === null) return prompt;
  return prompt.trim().length === 0
    ? answer
    : `${prompt.trimEnd()}${displacedAnswerSeparator}${answer}`;
}

export function withdrawDisplacedCustomAnswerFromPrompt(
  prompt: string,
  displacedAnswer: string,
  laterAnswers: readonly string[],
): string {
  const suffix = [displacedAnswer, ...laterAnswers].join(displacedAnswerSeparator);
  if (!prompt.endsWith(suffix)) return prompt;
  const before = prompt.slice(0, -suffix.length);
  const after = laterAnswers.join(displacedAnswerSeparator);
  if (before.length === 0) return after;
  if (!before.endsWith(displacedAnswerSeparator)) return prompt;
  return after.length === 0 ? before.slice(0, -displacedAnswerSeparator.length) : before + after;
}

export function resolvePendingUserInputAnswer(
  draft: PendingUserInputDraftAnswer | undefined,
): string | null {
  const customAnswer = normalizeDraftAnswer(draft?.customAnswer);
  if (customAnswer) {
    return customAnswer;
  }

  return normalizeDraftAnswer(draft?.selectedOptionValue ?? draft?.selectedOptionLabel);
}

export function setPendingUserInputCustomAnswer(
  draft: PendingUserInputDraftAnswer | undefined,
  customAnswer: string,
): PendingUserInputDraftAnswer {
  const selectedOptionLabel =
    customAnswer.trim().length > 0 ? undefined : draft?.selectedOptionLabel;

  return {
    customAnswer,
    ...(selectedOptionLabel ? { selectedOptionLabel } : {}),
    ...(selectedOptionLabel && draft?.selectedOptionValue
      ? { selectedOptionValue: draft.selectedOptionValue }
      : {}),
  };
}

export function buildPendingUserInputAnswers(
  questions: ReadonlyArray<UserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
  attachedQuestionIds: ReadonlySet<string> = noAttachments,
): Record<string, string> | null {
  const answers: Array<readonly [string, string]> = [];

  for (const question of questions) {
    const draft = draftAnswers[question.id];
    const answer = resolvePendingUserInputAnswer(draft);
    if (!answer && !attachedQuestionIds.has(question.id)) {
      return null;
    }
    answers.push([
      question.id,
      answer && draft?.customAnswer?.trim() ? projectInlineReviewComments(answer) : (answer ?? ""),
    ]);
  }

  return Object.fromEntries(answers);
}

export function countAnsweredPendingUserInputQuestions(
  questions: ReadonlyArray<UserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
  attachedQuestionIds: ReadonlySet<string> = noAttachments,
): number {
  return questions.reduce((count, question) => {
    return resolvePendingUserInputAnswer(draftAnswers[question.id]) ||
      attachedQuestionIds.has(question.id)
      ? count + 1
      : count;
  }, 0);
}

export function findFirstUnansweredPendingUserInputQuestionIndex(
  questions: ReadonlyArray<UserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
): number {
  const unansweredIndex = questions.findIndex(
    (question) => !resolvePendingUserInputAnswer(draftAnswers[question.id]),
  );

  return unansweredIndex === -1 ? Math.max(questions.length - 1, 0) : unansweredIndex;
}

export function derivePendingUserInputProgress(
  questions: ReadonlyArray<UserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
  questionIndex: number,
  attachedQuestionIds: ReadonlySet<string> = noAttachments,
): PendingUserInputProgress {
  const normalizedQuestionIndex =
    questions.length === 0 ? 0 : Math.max(0, Math.min(questionIndex, questions.length - 1));
  const activeQuestion = questions[normalizedQuestionIndex] ?? null;
  const activeDraft = activeQuestion ? draftAnswers[activeQuestion.id] : undefined;
  const resolvedAnswer = resolvePendingUserInputAnswer(activeDraft);
  const customAnswer = activeDraft?.customAnswer ?? "";
  const answeredQuestionCount = countAnsweredPendingUserInputQuestions(
    questions,
    draftAnswers,
    attachedQuestionIds,
  );
  const isLastQuestion =
    questions.length === 0 ? true : normalizedQuestionIndex >= questions.length - 1;

  return {
    questionIndex: normalizedQuestionIndex,
    activeQuestion,
    activeDraft,
    selectedOptionLabel: activeDraft?.selectedOptionLabel,
    customAnswer,
    resolvedAnswer,
    usingCustomAnswer: customAnswer.trim().length > 0,
    answeredQuestionCount,
    isLastQuestion,
    isComplete: answeredQuestionCount === questions.length,
    canAdvance: Boolean(
      resolvedAnswer || (activeQuestion && attachedQuestionIds.has(activeQuestion.id)),
    ),
  };
}
