import { type ResolvedKeybindingsConfig } from "@tabs/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useMemo, type RefObject } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { shortcutLabelForCommand } from "../keybindings";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import {
  CommandCollection,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "./ui/command";
import { cn } from "~/lib/utils";

interface CommandPaletteResultsProps {
  emptyStateMessage?: string;
  groups: ReadonlyArray<CommandPaletteGroup>;
  highlightedItemValue?: string | null;
  isActionsOnly: boolean;
  neutralHighlight?: boolean;
  keybindings: ResolvedKeybindingsConfig;
  virtual?: {
    listId: string;
    scroll: RefObject<HTMLDivElement | null>;
    onHighlight: (value: string) => void;
  };
  onExecuteItem: (item: CommandPaletteActionItem | CommandPaletteSubmenuItem) => void;
}

export function CommandPaletteResults(props: CommandPaletteResultsProps) {
  if (props.groups.length === 0) {
    return (
      <div className="cmd-empty">
        {props.emptyStateMessage ??
          (props.isActionsOnly
            ? "No matching actions."
            : "No matching commands, projects, or threads.")}
      </div>
    );
  }
  if (props.virtual) return <VirtualCommandPaletteResults {...props} virtual={props.virtual} />;

  return (
    <CommandList>
      {props.groups.map((group) => (
        <CommandGroup items={group.items} key={group.value} data-result-group={group.value}>
          <CommandGroupLabel>{group.label}</CommandGroupLabel>
          <CommandCollection>
            {(item) =>
              item.disabled ? (
                <DisabledCommandPaletteResultRow item={item} key={item.value} />
              ) : (
                <CommandPaletteResultRow
                  item={item}
                  key={item.value}
                  keybindings={props.keybindings}
                  isActive={props.highlightedItemValue === item.value}
                  neutralHighlight={props.neutralHighlight ?? false}
                  onExecuteItem={props.onExecuteItem}
                />
              )
            }
          </CommandCollection>
        </CommandGroup>
      ))}
    </CommandList>
  );
}

function VirtualCommandPaletteResults({
  groups,
  keybindings,
  highlightedItemValue,
  onExecuteItem,
  virtual,
}: CommandPaletteResultsProps & { virtual: NonNullable<CommandPaletteResultsProps["virtual"]> }) {
  const rows = useMemo(() => {
    let optionIndex = 0;
    return groups.flatMap((group) => [
      { key: `group:${group.value}`, kind: "heading" as const, label: group.label, size: 28 },
      ...group.items.map((item) => ({
        key: `${group.value}:${item.value}`,
        kind: "option" as const,
        item,
        size: item.description ? 46 : 34,
        optionIndex: item.disabled ? undefined : optionIndex++,
      })),
    ]);
  }, [groups]);
  const optionCount = rows.reduce(
    (count, row) => count + Number(row.kind === "option" && row.optionIndex !== undefined),
    0,
  );
  const activeRow = rows.findIndex(
    (row) => row.kind === "option" && row.item.value === highlightedItemValue,
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    estimateSize: (index) => rows[index]!.size,
    getItemKey: (index) => rows[index]!.key,
    getScrollElement: () => virtual.scroll.current,
    overscan: 7,
    initialRect: { width: 0, height: 360 },
    rangeExtractor: (range: Range) => {
      const visible = defaultRangeExtractor(range);
      return activeRow >= 0 && !visible.includes(activeRow)
        ? [...visible, activeRow].sort((a, b) => a - b)
        : visible;
    },
  });
  useLayoutEffect(() => {
    if (activeRow >= 0) virtualizer.scrollToIndex(activeRow, { align: "auto" });
  }, [activeRow, virtualizer]);

  return (
    <CommandList id={virtual.listId} externalScroll>
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index]!;
          return (
            <div
              key={row.key}
              className="absolute inset-x-0"
              style={{ top: virtualRow.start, height: virtualRow.size }}
            >
              {row.kind === "heading" ? (
                <div data-slot="command-group-label" role="presentation">
                  {row.label}
                </div>
              ) : row.optionIndex === undefined ? (
                <DisabledCommandPaletteResultRow item={row.item} />
              ) : (
                <CommandPaletteResultRow
                  index={row.optionIndex}
                  optionCount={optionCount}
                  item={row.item}
                  keybindings={keybindings}
                  isActive={highlightedItemValue === row.item.value}
                  neutralHighlight={false}
                  onHighlight={virtual.onHighlight}
                  onExecuteItem={onExecuteItem}
                />
              )}
            </div>
          );
        })}
      </div>
    </CommandList>
  );
}

function DisabledCommandPaletteResultRow(props: {
  item: CommandPaletteActionItem | CommandPaletteSubmenuItem;
}) {
  return (
    <div className="flex min-h-[34px] select-none items-center gap-2.5 rounded-control px-2.5 py-1.5 opacity-64 [font-family:var(--font-row,var(--font-sans))]">
      {props.item.icon}
      {props.item.description ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5 cmd-name">
            {props.item.titleLeadingContent}
            <span className="truncate">{props.item.title}</span>
          </span>
          <span className="cmd-support truncate">{props.item.description}</span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 cmd-name">
          {props.item.titleLeadingContent}
          <span className="truncate">{props.item.title}</span>
        </span>
      )}
      {props.item.titleTrailingContent}
    </div>
  );
}

function CommandPaletteResultRow(props: {
  item: CommandPaletteActionItem | CommandPaletteSubmenuItem;
  isActive: boolean;
  neutralHighlight: boolean;
  keybindings: ResolvedKeybindingsConfig;
  index?: number;
  optionCount?: number;
  onHighlight?: (value: string) => void;
  onExecuteItem: (item: CommandPaletteActionItem | CommandPaletteSubmenuItem) => void;
}) {
  const shortcutLabel = props.item.shortcutCommand
    ? shortcutLabelForCommand(props.keybindings, props.item.shortcutCommand)
    : null;

  return (
    <CommandItem
      value={props.item.value}
      index={props.index}
      aria-selected={props.index === undefined ? undefined : props.isActive}
      aria-posinset={props.index === undefined ? undefined : props.index + 1}
      aria-setsize={props.optionCount}
      data-result-active={props.isActive && !props.neutralHighlight ? "" : undefined}
      className={cn(
        "cursor-pointer gap-2 hover:bg-transparent hover:text-inherit data-highlighted:bg-transparent data-highlighted:text-inherit data-selected:bg-transparent data-selected:text-inherit [&[data-highlighted][data-selected]]:bg-transparent [&[data-highlighted][data-selected]]:text-inherit",
        // The keyboard/mouse highlight is the control-radius background from command-palette.css.
        props.neutralHighlight &&
          "data-highlighted:bg-transparent! data-result-active:bg-transparent!",
      )}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onPointerMove={props.onHighlight ? () => props.onHighlight?.(props.item.value) : undefined}
      onClick={() => {
        props.onExecuteItem(props.item);
      }}
    >
      {props.item.icon}
      {props.item.description ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5 cmd-name">
            {props.item.titleLeadingContent}
            <span className="truncate">{props.item.title}</span>
          </span>
          <span className="cmd-support truncate">{props.item.description}</span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 cmd-name">
          {props.item.titleLeadingContent}
          <span className="truncate">{props.item.title}</span>
        </span>
      )}
      {props.item.titleTrailingContent}
      {props.item.timestamp ? (
        <span className="cmd-meta min-w-12 text-right">{props.item.timestamp}</span>
      ) : null}
      {shortcutLabel ? <CommandShortcut>{shortcutLabel}</CommandShortcut> : null}
      {props.item.kind === "submenu" ? (
        <ChevronRightIcon className="ml-auto size-4 shrink-0 text-muted-foreground/50" />
      ) : null}
    </CommandItem>
  );
}
