import { useAtomValue } from "@effect/atom-react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  CommandIcon,
  CornerDownLeftIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  TerminalSquareIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import type { TerminalQuickCommand } from "@tabs/contracts";
import { useConfirm } from "../../hooks/useConfirm";
import { useTerminalQuickCommands } from "../../hooks/useTerminalQuickCommands";
import {
  moveQuickCommand,
  newTerminalQuickCommandDraft,
  QUICK_COMMAND_TEMPLATES,
  quickCommandFromDraft,
  quickCommandFromLine,
  quickCommandTitle,
  removeQuickCommand,
  searchQuickCommands,
  upsertQuickCommand,
  type TerminalQuickCommandDraft,
} from "../../lib/terminalQuickCommands";
import { randomUUID } from "../../lib/utils";
import { projectsAtom } from "../../state/threads";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { TerminalQuickCommandDialog } from "../terminal-quick-commands/TerminalQuickCommandDialog";
import { SettingsSection, SettingsSectionHeader } from "./SettingsLayout";

function draftFrom(command: TerminalQuickCommand): TerminalQuickCommandDraft {
  return { ...command };
}

const metaFont = { fontFamily: "var(--font-ui-meta, var(--font-sans))" };
const monoFont = { fontFamily: "var(--font-mono)" };

function CommandRow(props: {
  command: TerminalQuickCommand;
  scopeLabel: string;
  canDrag: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { command } = props;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: command.id, disabled: !props.canDrag });
  const lines = command.command.split(/\r?\n/);
  const firstLine = lines[0];
  const extraLines = lines.length - 1;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      className="group flex items-center gap-3 bg-transparent px-3 py-3 transition-colors hover:bg-muted/30 focus-within:bg-muted/30 data-[dragging]:relative data-[dragging]:z-10 data-[dragging]:bg-muted data-[dragging]:shadow-lg sm:px-4"
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        disabled={!props.canDrag}
        aria-label={`Reorder ${quickCommandTitle(command)}`}
        className="-ml-1 flex size-6 shrink-0 cursor-grab items-center justify-center rounded-[var(--radius-control)] text-muted-foreground/40 opacity-60 transition-opacity group-hover:opacity-100 hover:bg-foreground/8 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing disabled:cursor-default disabled:opacity-20"
        {...attributes}
        {...listeners}
      >
        <GripVerticalIcon className="size-4" />
      </button>
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-tile)] border border-border/60 bg-muted/40 text-muted-foreground"
      >
        <TerminalSquareIcon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span
            className="truncate text-sm font-medium text-foreground"
            style={{ fontFamily: "var(--font-row, var(--font-sans))" }}
          >
            {quickCommandTitle(command)}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground" style={metaFont}>
            {props.scopeLabel}
            {command.appendEnter ? "" : " · waits for Enter"}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <code className="shrink-0 max-w-full truncate text-foreground/80" style={monoFont}>
            <span aria-hidden="true" className="select-none text-muted-foreground/60">
              ${" "}
            </span>
            {firstLine}
            {extraLines > 0 ? (
              <span className="text-muted-foreground"> +{extraLines} more</span>
            ) : null}
          </code>
          {command.cwd ? (
            <span className="min-w-0 truncate text-[11px]" style={metaFont}>
              in <span style={monoFont}>{command.cwd}</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Edit ${quickCommandTitle(command)}`}
          onClick={props.onEdit}
        >
          <PencilIcon className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete ${quickCommandTitle(command)}`}
          className="hover:text-destructive"
          onClick={props.onDelete}
        >
          <Trash2Icon className="size-4" />
        </Button>
      </div>
    </li>
  );
}

const RUN_FROM = [
  { icon: ZapIcon, label: "Terminal toolbar", detail: "the lightning bolt" },
  { icon: CommandIcon, label: "Command Palette", detail: "search by name" },
  { icon: SparklesIcon, label: "Quick Actions", detail: "from anywhere" },
] as const;

export default function TerminalCommandsSettings() {
  const { commands, save } = useTerminalQuickCommands();
  const projects = useAtomValue(projectsAtom);
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<TerminalQuickCommandDraft | null>(null);
  const [query, setQuery] = useState("");
  const [line, setLine] = useState("");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const projectOptions = useMemo(
    () => projects.map((project) => ({ id: project.id, name: project.title ?? project.name })),
    [projects],
  );
  const scopeLabel = (command: TerminalQuickCommand) => {
    const { scope } = command;
    if (scope.type === "global") return "All projects";
    return (
      projectOptions.find((project) => project.id === scope.projectId)?.name ?? "Unknown project"
    );
  };
  const shown = useMemo(() => searchQuickCommands(commands, query), [commands, query]);
  const filtering = query.trim().length > 0;

  const remove = async (command: TerminalQuickCommand) => {
    const ok = await confirm(`Delete "${quickCommandTitle(command)}"? This cannot be undone.`);
    if (ok) void save(removeQuickCommand(commands, command.id));
  };

  const addLine = (event?: FormEvent) => {
    event?.preventDefault();
    const next = quickCommandFromLine(randomUUID(), line);
    if (!next) return;
    void save(upsertQuickCommand(commands, next));
    setLine("");
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const toIndex = commands.findIndex((command) => command.id === over.id);
    void save(moveQuickCommand(commands, String(active.id), toIndex));
  };

  const addWithTemplate = (template: { label: string; command: string }) => {
    const next = quickCommandFromLine(randomUUID(), template.command, template.label);
    if (next) void save(upsertQuickCommand(commands, next));
  };

  return (
    <div className="space-y-6">
      <SettingsSectionHeader
        title="Terminal Commands"
        description="Save commands you type often and run them in the active terminal."
      />
      <SettingsSection title="Add a command">
        <form onSubmit={addLine} className="space-y-2.5 p-4 sm:p-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] border border-border bg-background/60 pl-4 pr-1.5 transition-colors focus-within:border-ring">
              <span
                aria-hidden="true"
                className="select-none text-sm text-muted-foreground"
                style={monoFont}
              >
                $
              </span>
              <Input
                value={line}
                aria-label="New command"
                placeholder="npm run dev"
                className="h-10 border-0 bg-transparent px-0 shadow-none before:hidden focus-visible:ring-0"
                style={monoFont}
                onChange={(event) => setLine(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={!line.trim()} className="shrink-0">
                Add <CornerDownLeftIcon className="size-3" />
              </Button>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0"
              onClick={() => setEditing(newTerminalQuickCommandDraft(randomUUID()))}
            >
              <SlidersHorizontalIcon className="size-4" />
              More options
            </Button>
          </div>
          <p className="text-xs text-muted-foreground" style={metaFont}>
            Press Enter to save it for every project. Use More options to name it, pick a project or
            folder, or stop it from pressing Enter for you.
          </p>
        </form>
      </SettingsSection>
      <SettingsSection
        title={commands.length > 0 ? `Saved commands · ${commands.length}` : "Saved commands"}
        headerAction={
          commands.length > 4 || query !== "" ? (
            <div className="relative w-32 sm:w-56">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={query}
                aria-label="Search commands"
                placeholder="Search commands"
                className="h-8 pl-8 text-xs"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          ) : null
        }
      >
        {commands.length === 0 ? (
          <div className="space-y-5 px-5 py-8">
            <div className="space-y-1.5 text-center">
              <p className="text-sm font-medium text-foreground">
                One click to run what you always type
              </p>
              <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
                Saved commands are typed into the terminal you are looking at. Start with one of
                these, or write your own above.
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {QUICK_COMMAND_TEMPLATES.map((template) => (
                <button
                  key={template.command}
                  type="button"
                  aria-label={`Add ${template.command}`}
                  onClick={() => addWithTemplate(template)}
                  className="group flex items-center gap-3 rounded-[var(--radius-tile)] border border-border/70 bg-background/40 px-3.5 py-3 text-left transition-colors hover:border-border hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-tile)] bg-muted/60 text-muted-foreground group-hover:text-foreground"
                  >
                    <PlusIcon className="size-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">{template.label}</span>
                    <span className="block truncate text-xs text-muted-foreground" style={monoFont}>
                      $ {template.command}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : shown.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            Nothing matches that search.
          </p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
            onDragEnd={onDragEnd}
          >
            <SortableContext
              items={shown.map((command) => command.id)}
              strategy={verticalListSortingStrategy}
            >
              <ul className="divide-y divide-border/50" aria-label="Saved commands">
                {shown.map((command) => (
                  <CommandRow
                    key={command.id}
                    command={command}
                    scopeLabel={scopeLabel(command)}
                    canDrag={!filtering}
                    onEdit={() => setEditing(draftFrom(command))}
                    onDelete={() => void remove(command)}
                  />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border/50 px-4 py-3 sm:px-5">
          <span
            className="text-[11px] uppercase tracking-wide text-muted-foreground/70"
            style={metaFont}
          >
            Run from
          </span>
          {RUN_FROM.map(({ icon: Icon, label, detail }) => (
            <span
              key={label}
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              style={metaFont}
            >
              <Icon aria-hidden="true" className="size-3.5" />
              <span className="text-foreground/80">{label}</span>
              <span className="text-muted-foreground/70">{detail}</span>
            </span>
          ))}
          {commands.length > 1 && !filtering ? (
            <span className="ml-auto text-[11px] text-muted-foreground" style={metaFont}>
              Drag <GripVerticalIcon className="inline size-3" /> or press <Kbd>Space</Kbd> then
              arrows to reorder
            </span>
          ) : null}
        </div>
      </SettingsSection>
      <TerminalQuickCommandDialog
        draft={editing}
        projects={projectOptions}
        onCancel={() => setEditing(null)}
        onSave={(draft) => {
          void save(upsertQuickCommand(commands, quickCommandFromDraft(draft)));
          setEditing(null);
        }}
      />
      {confirmDialog}
    </div>
  );
}
