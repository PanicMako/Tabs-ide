import {
  ArrowRightIcon,
  CheckIcon,
  FolderPlusIcon,
  LoaderCircleIcon,
  MonitorIcon,
  MoonIcon,
  SunIcon,
} from "lucide-react";
import {
  SetupCard,
  SETUP_ACTION_CLASS,
  SETUP_BACK_CLASS,
  SETUP_EYEBROW_CLASS,
  SETUP_GHOST_CLASS,
} from "./SetupCard";
import { WorkbenchPreview } from "./WorkbenchPreview";

type Appearance = "system" | "dark" | "light";
export type SetupProjectStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "adding" }
  | { readonly kind: "added"; readonly name: string }
  | { readonly kind: "exists"; readonly name: string }
  | { readonly kind: "error"; readonly message: string };

const ICONS = [
  { id: "system", label: "System", description: "Follows your appearance" },
  { id: "dark", label: "Dark", description: "Ivory on ink" },
  { id: "light", label: "Light", description: "Cobalt on white" },
] as const;
const MODES = [
  { id: "system", label: "System", icon: MonitorIcon },
  { id: "dark", label: "Dark", icon: MoonIcon },
  { id: "light", label: "Light", icon: SunIcon },
] as const;

function StepFooter({
  onBack,
  onNext,
  nextLabel,
  disabled = false,
  secondaryAction,
  status,
}: {
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly nextLabel: string;
  readonly disabled?: boolean;
  readonly secondaryAction?: React.ReactNode;
  readonly status?: React.ReactNode;
}) {
  return (
    <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
      <button type="button" disabled={disabled} onClick={onBack} className={SETUP_BACK_CLASS}>
        <ArrowRightIcon aria-hidden="true" className="size-3.5 rotate-180" />
        Back<span className="sr-only"> to previous setup step</span>
      </button>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        {status}
        {secondaryAction}
        <button type="button" disabled={disabled} onClick={onNext} className={SETUP_ACTION_CLASS}>
          {nextLabel}
          <ArrowRightIcon aria-hidden="true" className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function AppIconStep({
  selected,
  onSelect,
  onBack,
  onNext,
}: {
  readonly selected: Appearance;
  readonly onSelect: (value: Appearance) => void;
  readonly onBack: () => void;
  readonly onNext: () => void;
}) {
  return (
    <SetupCard labelledBy="setup-icon-title" step={2}>
      <div className="grid grid-cols-1 items-center gap-10 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:gap-12 md:py-6">
        <div>
          <p className={SETUP_EYEBROW_CLASS}>A familiar face</p>
          <h2
            id="setup-icon-title"
            style={{ fontFamily: "var(--font-display, var(--font-sans))" }}
            className="setup-headline text-white"
          >
            Choose your <br />
            app icon.
          </h2>
          <p className="setup-supporting-copy mt-6 max-w-xs text-base leading-7 text-white/85">
            The same Tabs, with a look that feels at home in your Dock and app switcher.
          </p>
          <p className="setup-supporting-copy mt-4 text-sm text-white/85">
            You can change it anytime in Settings.
          </p>
        </div>
        <div className="rounded-surface border border-white/15 bg-white/[.06] p-3 shadow-xl shadow-black/15 sm:p-4">
          <div role="group" aria-label="App icon style" className="grid grid-cols-3 gap-2">
            {ICONS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={selected === item.id}
                aria-label={`${item.label} app icon`}
                onClick={() => onSelect(item.id)}
                className={`relative flex min-w-0 flex-col items-center gap-3 rounded-control px-2 pb-5 pt-9 text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${selected === item.id ? "bg-white/15 shadow-sm" : "hover:bg-white/10"}`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute right-3 top-3 flex size-4 items-center justify-center rounded-full border ${selected === item.id ? "border-white bg-white text-neutral-800" : "border-white/40"}`}
                >
                  {selected === item.id && <CheckIcon className="size-2.5" />}
                </span>
                <img
                  src={`/onboarding/app-icon-${item.id}.png`}
                  alt=""
                  className="aspect-square h-auto w-16 max-w-full rounded-surface shadow-md sm:w-24"
                />
                <span className="flex max-w-full flex-col items-center gap-0.5 text-center wrap-anywhere">
                  <span className="text-xs font-semibold">{item.label}</span>
                  <span className="text-[11px] text-white/85">{item.description}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <StepFooter onBack={onBack} onNext={onNext} nextLabel="Choose appearance" />
    </SetupCard>
  );
}

export function AppearanceStep({
  selected,
  resolvedMode,
  onSelect,
  onBack,
  onLaunch,
  launching,
  onAddProject,
  projectStatus = { kind: "idle" },
}: {
  readonly selected: Appearance;
  readonly resolvedMode: "light" | "dark";
  readonly onSelect: (value: Appearance) => void;
  readonly onBack: () => void;
  readonly onLaunch: () => void;
  readonly launching: boolean;
  readonly onAddProject?: () => void;
  readonly projectStatus?: SetupProjectStatus;
}) {
  return (
    <SetupCard labelledBy="setup-appearance-title" step={3}>
      <div className="grid grid-cols-1 items-center gap-10 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:gap-12 md:py-6">
        <div>
          <p className={SETUP_EYEBROW_CLASS}>Set the mood</p>
          <h2
            id="setup-appearance-title"
            style={{ fontFamily: "var(--font-display, var(--font-sans))" }}
            className="setup-headline text-white"
          >
            Choose your <br />
            appearance.
          </h2>
          <p className="setup-supporting-copy mt-6 max-w-xs text-base leading-7 text-white/85">
            Light, dark, or in step with your system. Find the space you like working in.
          </p>
          <p className="setup-supporting-copy mt-4 max-w-xs text-sm leading-6 text-white/85">
            More themes, fonts, and editor colors are waiting in Settings.
          </p>
        </div>
        <div>
          <div
            role="group"
            aria-label="Interface appearance"
            className="mb-4 flex gap-1 rounded-full border border-white/15 bg-white/[.06] p-1"
          >
            {MODES.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={selected === id}
                aria-label={`${label} appearance`}
                onClick={() => onSelect(id)}
                className={`inline-flex flex-1 items-center justify-center gap-2 rounded-full px-2 py-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${selected === id ? "bg-white text-neutral-800 shadow-sm" : "text-white/80 hover:bg-white/10"}`}
              >
                <Icon aria-hidden="true" className="size-3.5" />
                {label}
              </button>
            ))}
          </div>
          <WorkbenchPreview mode={resolvedMode} />
          <p className="mt-3 text-center text-xs text-white/85">Preview of your workspace</p>
        </div>
      </div>
      <StepFooter
        onBack={onBack}
        onNext={onLaunch}
        nextLabel={launching ? "Opening Tabs..." : "Enter Tabs"}
        disabled={launching}
        status={<ProjectStatusNote status={projectStatus} />}
        secondaryAction={
          onAddProject ? (
            <button
              type="button"
              disabled={launching || projectStatus.kind === "adding"}
              onClick={onAddProject}
              className={SETUP_GHOST_CLASS}
            >
              <FolderPlusIcon aria-hidden="true" className="size-3.5" />
              <span>Add a project to get started</span>
            </button>
          ) : undefined
        }
      />
    </SetupCard>
  );
}

function ProjectStatusNote({ status }: { readonly status: SetupProjectStatus }) {
  let text: string | null = null;
  if (status.kind === "adding") text = "Adding project...";
  else if (status.kind === "added") text = `Added ${status.name}.`;
  else if (status.kind === "exists") text = `${status.name} is already in Tabs.`;
  else if (status.kind === "error") text = status.message;
  return (
    <span
      role={status.kind === "error" ? "alert" : "status"}
      aria-live="polite"
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs wrap-anywhere ${status.kind === "error" ? "text-white" : "text-white/85"}`}
    >
      {status.kind === "adding" && (
        <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
      )}
      {text}
    </span>
  );
}
