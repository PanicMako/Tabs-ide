import { useId, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import {
  BookmarkPlusIcon,
  CopyIcon,
  CornerDownLeftIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ScanLineIcon,
  SendIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
  ListPlusIcon,
} from "lucide-react";
import { isMacPlatform } from "../../lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { DockUfoIcon } from "../DockUfoIcon";
import { DockLaunchpad } from "./DockLaunchpad";
import { formatDockMemory } from "./dockResources";
import { dockLabelFor, type DockItem, type DockItemStatus, type DockModel } from "./useDockModel";
import "./dock-workspace.css";
import "./dock-shared.css";

export const DOCK_STATUS_LABEL: Record<DockItemStatus, string> = {
  ready: "Ready",
  running: "Running",
  shell: "Shell open",
  done: "Finished",
  error: "Needs attention",
  stopped: "Stopped",
};

export function isDockLive(item: DockItem | undefined) {
  return item?.status === "running" || item?.status === "shell";
}

/** A small status mark. Colour carries meaning only: running, failed, idle. */
export function DockStatusDot({
  status,
  className,
}: {
  status: DockItemStatus;
  className?: string;
}) {
  return <i className={`dock-dot ${className ?? ""}`} data-status={status} aria-hidden="true" />;
}

/** Header shared by the new designs: identity, live summary, design picker and global actions. */
export function DockFrame({
  model,
  actions,
  children,
  className,
}: {
  model: DockModel;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`dock-workspace dock-x ${className ?? ""}`}>
      <header className="dock-x-header" data-empty={model.isEmpty || undefined}>
        <div className="dock-x-title">
          <DockUfoIcon className="size-5" />
          <h1>Dock</h1>
          <span className="dock-x-project" title={model.cwd}>
            {model.projectName}
          </span>
          <span className="dock-x-summary" data-live={model.runningCount > 0 || undefined}>
            <DockStatusDot status={model.runningCount > 0 ? "running" : "ready"} />
            {model.runningCount === 0 ? "Nothing running" : `${model.runningCount} running`}
            {model.attention.length > 0 && (
              <span className="dock-x-summary-alert">
                <DockStatusDot status="error" />
                {model.attention.length} need{model.attention.length === 1 ? "s" : ""} attention
              </span>
            )}
          </span>
          {model.totals && (
            <span className="dock-x-totals" title="All Dock processes">
              {model.totals.cpu.toFixed(1)}% CPU · {formatDockMemory(model.totals.memory)}
            </span>
          )}
        </div>
        <div className="dock-x-actions">
          {actions}
          <DockGlobalMenu model={model} />
        </div>
      </header>
      {model.isEmpty ? <DockEmpty model={model} /> : children}
    </div>
  );
}

/** Project-wide actions that every design keeps one click away. */
export function DockGlobalMenu({ model }: { model: DockModel }) {
  const canStartPresets = model.presets.some((item) => item.command && !isDockLive(item));
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-sm" />}
        aria-label="More Dock actions"
        title="More"
      >
        <MoreHorizontalIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={model.newTerminal}>
          <TerminalIcon /> New terminal
        </MenuItem>
        <MenuItem onClick={model.addPreset}>
          <ListPlusIcon /> New preset…
        </MenuItem>
        <MenuItem onClick={() => model.managePresets(model.selected?.preset?.id)}>
          <PencilIcon /> Edit presets…
        </MenuItem>
        {!model.isEmpty && (
          <>
            <MenuSeparator />
            {model.presets.length > 0 && (
              <MenuItem disabled={!canStartPresets} onClick={model.runAll}>
                <PlayIcon aria-hidden="true" /> Start all presets
              </MenuItem>
            )}
            {model.runningCount > 0 && (
              <MenuItem onClick={() => void model.stopAll()}>
                <SquareIcon aria-hidden="true" /> Stop all running
              </MenuItem>
            )}
            {model.terminals.length + model.running.length > 0 && (
              <MenuItem variant="destructive" onClick={model.closeAll}>
                <XIcon aria-hidden="true" /> Close all terminals
              </MenuItem>
            )}
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

/** Everything you can do to one command, in one menu. */
export function DockItemMenu({
  model,
  item,
  align = "end",
  className,
}: {
  model: DockModel;
  item: DockItem;
  align?: "start" | "center" | "end";
  className?: string;
}) {
  const live = isDockLive(item);
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={className} />}
        aria-label={`More actions for ${item.label}`}
        title="More"
        onClick={(event) => event.stopPropagation()}
      >
        <MoreHorizontalIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align={align}>
        {item.preset && (
          <MenuItem onClick={() => model.restart(item.id)}>
            <RefreshCwIcon /> Restart
          </MenuItem>
        )}
        {item.preset?.previewUrl && (
          <MenuItem onClick={() => model.preview(item.id)}>
            <ExternalLinkIcon /> Open preview
          </MenuItem>
        )}
        {item.preset?.previewUrl && (
          <MenuItem
            disabled={!model.canInspectPreview}
            onClick={() => model.inspectPreview(item.id)}
          >
            <ScanLineIcon /> Inspect interface
          </MenuItem>
        )}
        <MenuItem disabled={model.busy} onClick={() => void model.copyContext(item.id)}>
          <CopyIcon /> Copy context
        </MenuItem>
        <MenuItem disabled={model.busy} onClick={() => void model.addToDraft(item.id)}>
          <SendIcon /> Add to agent draft
        </MenuItem>
        {item.preset && (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => model.managePresets(item.id)}>
              <PencilIcon /> Edit preset…
            </MenuItem>
            {model.deletePreset && (
              <MenuItem variant="destructive" onClick={() => model.deletePreset?.(item.id)}>
                <Trash2Icon /> Delete preset
              </MenuItem>
            )}
          </>
        )}
        {(live || item.hasTerminal) && (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => void model.stop(item.id)}>
              {item.preset ? <SquareIcon /> : <XIcon />} {item.preset ? "Stop" : "Close terminal"}
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

/**
 * A command line: Enter runs it once in a new terminal, ⌘/Ctrl+Enter saves it as a preset and
 * runs it. The caller may intercept keys (for a suggestion list) through `onKeyDown`.
 */
export function DockRunField({
  model,
  value,
  onValueChange,
  onSubmit,
  onKeyDown,
  autoFocus,
  placeholder = "Run a command…",
  inputRef,
  className,
  hint = true,
  showSave = false,
}: {
  model: DockModel;
  value: string;
  onValueChange: (value: string) => void;
  onSubmit?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => boolean | void;
  autoFocus?: boolean;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
  hint?: boolean;
  showSave?: boolean;
}) {
  const hintId = useId();
  const saveModifier =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const submit = (save: boolean) => {
    const command = value.trim();
    if (!command) return;
    if (save) model.saveCommand({ label: dockLabelFor(command), command, run: true });
    else model.runCommand(command);
    onValueChange("");
    onSubmit?.();
  };
  const directory = model.cwd.split(/[\\/]/).filter(Boolean).at(-1) || model.projectName;
  return (
    <div className={`dock-run-field ${className ?? ""}`}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit(false);
        }}
      >
        <span className="dock-run-path" title={model.cwd}>
          {directory}
        </span>
        <span className="dock-run-caret" aria-hidden="true">
          ❯
        </span>
        <input
          data-plain
          ref={inputRef}
          value={value}
          autoFocus={autoFocus}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={(event) => {
            if (onKeyDown?.(event) === true) return;
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit(true);
            }
          }}
          placeholder={placeholder}
          aria-label={`Run a command in ${model.projectName}`}
          aria-describedby={hint ? hintId : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
        />
        <button
          type="submit"
          disabled={!value.trim()}
          aria-label="Run command"
          className="dock-run-go"
        >
          <CornerDownLeftIcon aria-hidden="true" />
        </button>
      </form>
      {hint && (
        <p id={hintId} className="dock-run-hint">
          <kbd>Enter</kbd> run once · <kbd>{saveModifier}+Enter</kbd> save as preset and run
        </p>
      )}
      {showSave && (
        <Button
          className="dock-run-save"
          variant="ghost"
          size="sm"
          disabled={!value.trim()}
          onClick={() => submit(true)}
        >
          <BookmarkPlusIcon aria-hidden="true" />
          <span>Save as preset and run</span>
          <kbd aria-hidden="true">{saveModifier}+Enter</kbd>
        </Button>
      )}
    </div>
  );
}

export function DockCommandLauncher({
  model,
  open,
  onOpenChange,
  id,
}: {
  model: DockModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  id?: string;
}) {
  const portal = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const [value, setValue] = useState("");
  return (
    <div className="dock-command-layer" ref={portal}>
      <Dialog.Root open={open} onOpenChange={onOpenChange} modal="trap-focus">
        <Dialog.Portal container={portal}>
          <Dialog.Backdrop className="dock-command-backdrop" />
          <Dialog.Popup
            className="dock-command-launcher"
            id={id}
            initialFocus={input}
            finalFocus={() => {
              const restoreFocus = !submitted.current;
              submitted.current = false;
              return restoreFocus;
            }}
          >
            <header>
              <TerminalIcon className="size-4" aria-hidden="true" />
              <Dialog.Title>Run a command</Dialog.Title>
              <Dialog.Close
                render={<Button variant="ghost" size="icon-xs" />}
                aria-label="Close command launcher"
                title="Close (Esc)"
              >
                <XIcon aria-hidden="true" />
              </Dialog.Close>
            </header>
            <DockRunField
              model={model}
              value={value}
              onValueChange={setValue}
              onSubmit={() => {
                submitted.current = true;
                onOpenChange(false);
              }}
              inputRef={input}
              hint={false}
              showSave
            />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

/** The terminal for an item, or a prompt to start it. */
export function DockTerminalSlot({
  model,
  item,
  terminal,
}: {
  model: DockModel;
  item: DockItem;
  terminal?: ReactNode;
}) {
  if (item.hasTerminal) {
    return <div className="dock-terminal-slot">{terminal ?? model.renderTerminal(item.id)}</div>;
  }
  return (
    <div className="dock-terminal-slot dock-terminal-idle">
      <div className="dock-idle-content">
        <div className="dock-idle-icon">
          <TerminalIcon className="size-5" aria-hidden="true" />
        </div>
        {item.preset ? (
          item.command ? (
            <>
              <h3>Ready to run</h3>
              <pre>
                <code>{item.command}</code>
              </pre>
              <Button
                size="sm"
                onClick={() => model.run(item.id)}
                aria-label={`Run preset ${item.label}`}
              >
                <PlayIcon aria-hidden="true" /> Run preset
              </Button>
            </>
          ) : (
            <>
              <h3>No command configured</h3>
              <Button size="sm" variant="outline" onClick={() => model.managePresets(item.id)}>
                <PencilIcon aria-hidden="true" /> Edit preset
              </Button>
            </>
          )
        ) : (
          <>
            <h3>Terminal closed</h3>
            <Button size="sm" variant="outline" onClick={model.addPreset}>
              <PlusIcon aria-hidden="true" /> Create a preset
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** The empty Dock for every design: run something, adopt a project script, or start fresh. */
export function DockEmpty({ model }: { model: DockModel }) {
  return (
    <div className="dock-body" data-empty>
      <DockLaunchpad
        projectName={model.projectName}
        cwd={model.cwd}
        onNewTerminal={model.newTerminal}
        onAdd={model.addPreset}
        onRunCommand={model.runCommand}
        onSaveCommand={(input) => model.saveCommand(input)}
        onSaveCommands={(inputs) => model.saveCommands(inputs)}
        loadSuggestions={model.loadSuggestions}
      />
    </div>
  );
}
