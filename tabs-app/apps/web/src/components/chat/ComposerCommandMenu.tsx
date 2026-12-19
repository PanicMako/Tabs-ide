import {
  type ProjectEntry,
  type ModelSlug,
  type ProviderDriverKind,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@tabs/contracts";
import {
  formatProviderSkillDisplayName,
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@tabs/client-runtime/providerSkills";
import type { WorkspaceAgentAction } from "@tabs/shared/workspaceAgentAction";
import { Fragment, memo, useLayoutEffect, useRef } from "react";
import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import { type ProviderPickerKind } from "../../session-logic";
import {
  BlocksIcon,
  BookOpenIcon,
  BotIcon,
  FolderIcon,
  GitPullRequestIcon,
  GlobeIcon,
  MessageSquareIcon,
  MonitorIcon,
  PackageIcon,
  SettingsIcon,
  SmartphoneIcon,
  TerminalIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import { Command, CommandItem, CommandList } from "../ui/command";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { VscodeEntryIcon } from "./VscodeEntryIcon";
import "./composer-menu.css";

export type ComposerCommandItem =
  | {
      id: string;
      type: "relay";
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread";
      replacement: string;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: ProjectEntry["kind"];
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "pull-request";
      replacement: string;
      query: string;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "workspace-action";
      name: WorkspaceAgentAction;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "model";
      instanceId?: string;
      provider: ProviderPickerKind;
      driverKind?: ProviderDriverKind;
      providerDisplayName?: string;
      accentColor?: string | undefined;
      showInstanceBadge?: boolean;
      model: ModelSlug;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      skill: ServerProviderSkill;
      label: string;
      description: string;
    };

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId?: string | undefined;
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  pullRequestError?: string | null;
  triggerKind: ComposerTriggerKind | null;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const showHeadings = new Set(props.items.map(headingGroup)).size > 1;

  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const item = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    item?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue) => {
        props.onHighlightedItemChange(
          typeof highlightedValue === "string" ? highlightedValue : null,
        );
      }}
    >
      <div
        ref={listRef}
        className="relative flex min-h-0 w-full flex-col overflow-hidden rounded-xl border border-border/80 bg-popover/96 shadow-xl backdrop-blur-xs"
        data-composer-command-menu="true"
      >
        <CommandList
          id={props.listId}
          aria-label="Composer suggestions"
          className="cm-list max-h-[min(22rem,45vh)] min-h-0 scroll-py-2 overflow-y-auto overscroll-contain not-empty:p-1"
        >
          {props.items.map((item, index) => {
            const heading = showHeadings ? headingFor(item, props.items[index - 1]) : null;
            return (
              <Fragment key={item.id}>
                {heading ? (
                  <div role="presentation" className="cm-heading">
                    {heading}
                  </div>
                ) : null}
                <ComposerCommandMenuItem
                  optionId={props.listId ? `${props.listId}-${item.id}` : undefined}
                  item={item}
                  triggerKind={props.triggerKind}
                  resolvedTheme={props.resolvedTheme}
                  isActive={props.activeItemId === item.id}
                  onSelect={props.onSelect}
                />
              </Fragment>
            );
          })}
        </CommandList>
        {props.items.length === 0 && (
          <p role="status" className="cm-empty">
            {props.triggerKind === "pull-request"
              ? props.isLoading
                ? "Searching pull requests..."
                : (props.pullRequestError ?? "No matching pull requests.")
              : props.isLoading
                ? props.triggerKind === "skill"
                  ? "Searching skills..."
                  : "Searching workspace files..."
                : props.triggerKind === "path"
                  ? "No matching files, folders, conversations, models, or workspace actions."
                  : props.triggerKind === "skill"
                    ? "No matching skills."
                    : "No matching command."}
          </p>
        )}
      </div>
    </Command>
  );
});

const HEADING_BY_GROUP: Record<string, string> = {
  thread: "Conversations",
  path: "Files and folders",
  "pull-request": "Pull requests",
  model: "Models",
  command: "Commands",
  "workspace-action": "Workspace actions",
  skill: "Skills",
};

const WORKSPACE_ACTION_ICONS = {
  dock: TerminalIcon,
  browser: GlobeIcon,
  computer: MonitorIcon,
  devices: SmartphoneIcon,
};

function headingGroup(item: ComposerCommandItem): string {
  return item.type === "slash-command" || item.type === "provider-slash-command"
    ? "command"
    : item.type;
}

function headingFor(item: ComposerCommandItem, previous: ComposerCommandItem | undefined) {
  const group = headingGroup(item);
  return previous && headingGroup(previous) === group ? null : (HEADING_BY_GROUP[group] ?? null);
}

const SKILL_SOURCE_ICON_BY_KIND: Record<ProviderSkillSourceKind, LucideIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<ProviderSkillSourceKind, string> = {
  app: "App",
  repo: "Repo",
  project: "Project",
  personal: "Personal",
  system: "System",
  other: "Provider",
};

function SkillSourceBadge(props: { kind: ProviderSkillSourceKind; showSkillSuffix?: boolean }) {
  const Icon = SKILL_SOURCE_ICON_BY_KIND[props.kind];
  return (
    <span className="cm-item-meta inline-flex items-center gap-1">
      <Icon aria-hidden="true" className="size-3 text-current" />
      <span>{SKILL_SOURCE_LABEL_BY_KIND[props.kind]}</span>
      {props.showSkillSuffix ? <span>Skill</span> : null}
    </span>
  );
}

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  item: ComposerCommandItem;
  optionId?: string | undefined;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const skillSourceKind =
    props.item.type === "skill" ? resolveProviderSkillSourceKind(props.item.skill) : null;
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill" ? props.item.skill : null;
  const WorkspaceActionIcon =
    props.item.type === "workspace-action" ? WORKSPACE_ACTION_ICONS[props.item.name] : null;

  return (
    <CommandItem
      value={props.item.id}
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      data-active={props.isActive}
      data-composer-item-id={props.item.id}
      className={cn("cm-item min-h-10 cursor-pointer select-none gap-3 py-1.5 text-[13px]")}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        props.onSelect(props.item);
      }}
    >
      {props.item.type === "path" ? (
        <VscodeEntryIcon
          pathValue={props.item.path}
          kind={props.item.pathKind}
          theme={props.resolvedTheme}
        />
      ) : null}
      {props.item.type === "relay" ? (
        <BookOpenIcon className="size-4 text-muted-foreground/80" />
      ) : null}
      {props.item.type === "pull-request" ? (
        <GitPullRequestIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      ) : null}
      {props.item.type === "thread" ? (
        <MessageSquareIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      ) : null}
      {props.item.type === "slash-command" ? (
        <BotIcon className="size-4 text-muted-foreground/80" />
      ) : null}
      {WorkspaceActionIcon ? (
        <WorkspaceActionIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      ) : null}
      {props.item.type === "provider-slash-command" ? (
        <BotIcon className="size-4 text-muted-foreground/80" />
      ) : null}
      {props.item.type === "skill" ? (
        <BlocksIcon className="size-4 text-muted-foreground/80" />
      ) : null}
      {props.item.type === "model" ? (
        props.item.driverKind ? (
          <ProviderInstanceIcon
            driverKind={props.item.driverKind}
            displayName={props.item.providerDisplayName ?? props.item.driverKind}
            accentColor={props.item.accentColor}
            showBadge={props.item.showInstanceBadge ?? false}
            className="size-4 shrink-0"
            iconClassName="size-4"
          />
        ) : (
          <span className="cm-item-meta">model</span>
        )
      ) : null}
      <span className="cm-item-text">
        <span className="cm-item-name">
          {isSlashSkill ? (
            <>
              <span className="text-muted-foreground/70">/skill:</span>
              {formatProviderSkillDisplayName(isSlashSkill)}
            </>
          ) : (
            props.item.label
          )}
        </span>
        {props.item.description ? (
          <span className="cm-item-support cm-item-support-clip">{props.item.description}</span>
        ) : null}
      </span>
      {skillSourceKind ? (
        <SkillSourceBadge kind={skillSourceKind} showSkillSuffix={props.triggerKind === "skill"} />
      ) : null}
    </CommandItem>
  );
});
