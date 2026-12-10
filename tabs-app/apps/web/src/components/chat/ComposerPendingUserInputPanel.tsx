import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useId,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { PendingUserInputProgress } from "../../pendingUserInput";
import { cn } from "~/lib/utils";
import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";

interface PendingUserInputPanelProps {
  progress: PendingUserInputProgress;
  questionCount: number;
  isResponding: boolean;
  nextDisabled: boolean;
  editor: ReactNode;
  attachments?: ReactNode;
  tools?: ReactNode;
  onSelectOption: (questionId: string, optionLabel: string, optionValue?: string) => void;
  onAdvance: () => void;
  onPrevious: () => void;
}

export function ComposerPendingUserInputPanel({
  progress,
  questionCount,
  isResponding,
  nextDisabled,
  editor,
  attachments,
  tools,
  onSelectOption,
  onAdvance,
  onPrevious,
}: PendingUserInputPanelProps) {
  const t = useT();
  const headingId = useId();
  const question = progress.activeQuestion;
  const pendingSelection = useRef<{ questionId: string; label: string } | null>(null);
  const questionTitle = useRef<HTMLHeadingElement>(null);
  const focusNextQuestion = useRef(false);

  useLayoutEffect(() => {
    if (!focusNextQuestion.current) return;
    focusNextQuestion.current = false;
    questionTitle.current?.focus();
  }, [question?.id]);

  useEffect(() => {
    const selection = pendingSelection.current;
    if (!selection) return;
    if (selection.questionId !== question?.id || selection.label !== progress.selectedOptionLabel) {
      pendingSelection.current = null;
      return;
    }
    if (nextDisabled) return;
    // The selected answer is committed. Advance without waiting on an animation or timer.
    pendingSelection.current = null;
    focusNextQuestion.current = !progress.isLastQuestion;
    onAdvance();
  }, [nextDisabled, onAdvance, progress, question?.id]);

  if (!question) return null;

  const submit = () => {
    pendingSelection.current = null;
    focusNextQuestion.current = !progress.isLastQuestion;
    onAdvance();
  };
  const selectOption = (option: (typeof question.options)[number]) => {
    pendingSelection.current = { questionId: question.id, label: option.label };
    onSelectOption(question.id, option.label, option.value);
  };
  const onShortcut = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      isResponding ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      !/^[1-9]$/.test(event.key) ||
      !event.currentTarget.contains(event.target as Node) ||
      (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.matches("input, textarea, select")))
    ) {
      return;
    }
    const option = question.options[Number(event.key) - 1];
    if (!option) return;
    event.preventDefault();
    selectOption(option);
  };

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={isResponding}
      className="composer-question"
      onKeyDown={onShortcut}
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
          <MessageCircleQuestionIcon aria-hidden="true" className="size-4 shrink-0" />
          <span className="break-words">{question.header}</span>
        </span>
        {questionCount > 1 && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("Previous question")}
              onClick={() => {
                pendingSelection.current = null;
                focusNextQuestion.current = true;
                onPrevious();
              }}
              disabled={isResponding || progress.questionIndex === 0}
            >
              <ChevronLeftIcon aria-hidden="true" />
            </Button>
            <span aria-live="polite" className="px-1 text-xs tabular-nums text-muted-foreground">
              {t("{current} of {total}", {
                current: progress.questionIndex + 1,
                total: questionCount,
              })}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("Go to next question")}
              onClick={submit}
              disabled={progress.isLastQuestion || nextDisabled}
            >
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          </div>
        )}
      </header>
      <h3
        ref={questionTitle}
        id={headingId}
        tabIndex={-1}
        className="composer-question-title"
        aria-live="polite"
      >
        {question.question}
      </h3>
      {question.options.length > 0 && (
        <div className="composer-question-options" role="group" aria-label={t("Suggested answers")}>
          {question.options.map((option, index) => {
            const isSelected = progress.selectedOptionLabel === option.label;
            return (
              <button
                key={`${question.id}:${option.label}`}
                type="button"
                disabled={isResponding}
                aria-pressed={isSelected}
                aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
                onClick={() => selectOption(option)}
                className={cn("composer-question-option", isSelected && "is-selected")}
              >
                {index < 9 && <kbd aria-hidden="true">{index + 1}</kbd>}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{option.label}</span>
                  {option.description && option.description !== option.label && (
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
                {isSelected && <CheckIcon aria-hidden="true" className="size-4 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
      <div className="composer-question-answer">
        {editor && (
          <div className="composer-question-reply">
            <PencilIcon
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <div className="min-w-0 flex-1">{editor}</div>
          </div>
        )}
        {attachments}
        {(editor || tools || question.options.length === 0) && (
          <div className="composer-question-actions">
            {tools}
            <Button
              size="sm"
              className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-center sm:h-auto sm:min-h-7"
              disabled={nextDisabled}
              onClick={submit}
            >
              {isResponding
                ? t("Submitting…")
                : progress.isLastQuestion
                  ? t("Submit answers")
                  : t("Next question")}
            </Button>
          </div>
        )}
      </div>
      {isResponding && (
        <span className="sr-only" role="status">
          {t("Submitting…")}
        </span>
      )}
    </section>
  );
}
