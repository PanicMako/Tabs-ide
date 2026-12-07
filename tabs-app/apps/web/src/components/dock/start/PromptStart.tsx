import { useEffect, useId, useMemo, useRef, useState } from "react";
import { BookmarkPlusIcon, CornerDownLeftIcon } from "lucide-react";
import {
  directoryName,
  plural,
  presetLabelFor,
  useStartScripts,
  type LaunchpadProps,
  type StartScript,
} from "./startShared";
import { isMacPlatform } from "../../../lib/utils";
import { DockUfoIcon } from "../../DockUfoIcon";
import { Kbd, Rise, ScriptSkeleton, StartFooterActions } from "./StartParts";
import "./prompt-start.css";

interface Entry {
  key: string;
  command: string;
  label: string;
  hint: string;
  typed: boolean;
  script: StartScript | null;
}

/**
 * A command line first, like opening a fresh terminal in the project. The project's scripts are
 * the completions underneath: the arrows choose, Enter runs once, Command+Enter keeps the command
 * as a preset and runs it, Tab fills it into the line so you can edit it.
 */
export function PromptStart({
  projectName,
  cwd,
  onNewTerminal,
  onAdd,
  onRunCommand,
  onSaveCommand,
  loadSuggestions,
}: LaunchpadProps) {
  const { ready, scripts } = useStartScripts(loadSuggestions);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const hintId = useId();
  const directory = directoryName(cwd, projectName);
  const saveModifier =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const entries = useMemo<Entry[]>(() => {
    const query = text.trim().toLowerCase();
    const matches = scripts.filter(
      (script) =>
        !query ||
        script.name.toLowerCase().includes(query) ||
        script.command.toLowerCase().includes(query),
    );
    const list: Entry[] = [];
    if (query && !scripts.some((script) => script.command.toLowerCase() === query)) {
      list.push({
        key: "typed",
        command: text.trim(),
        label: text.trim(),
        hint: "Your command",
        typed: true,
        script: null,
      });
    }
    for (const script of matches) {
      list.push({
        key: script.name,
        command: script.command,
        label: script.command,
        hint: script.hint,
        typed: false,
        script,
      });
    }
    return list;
  }, [scripts, text]);

  const active = entries.length ? Math.min(picked ?? 0, entries.length - 1) : -1;
  const current = active >= 0 ? entries[active] : undefined;

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, entries]);

  const run = (entry: Entry | undefined, keep: boolean) => {
    if (!entry) return;
    if (keep) {
      onSaveCommand({
        label: entry.script?.name ?? presetLabelFor(entry.command),
        command: entry.command,
        run: true,
      });
    } else onRunCommand(entry.command);
    setText("");
    setPicked(null);
  };

  const optionId = (index: number) => `${listId}-${index}`;
  const found = scripts.length;

  return (
    <section className="dock-setup" aria-label="Run a command">
      <Rise className="dst dst-prompt">
        <header className="dst-head">
          <p className="dst-eyebrow">
            <DockUfoIcon className="size-4" />
            <b>Dock</b>
            <i aria-hidden="true">/</i>
            <span title={cwd}>{projectName}</span>
          </p>
          <h2>What do you want to run in {projectName}?</h2>
          <p className="dst-sub">
            Type a command, or pick one of this project's scripts below. Each one opens in its own
            Dock tab.
          </p>
        </header>

        <div className="dst-stack">
          <div className="dst-promptbox">
            <span className="dst-promptpath" title={cwd}>
              {directory}
            </span>
            <span className="dst-promptcaret" aria-hidden="true">
              ❯
            </span>
            <input
              data-plain
              ref={inputRef}
              role="combobox"
              aria-expanded={entries.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-describedby={hintId}
              aria-activedescendant={active >= 0 ? optionId(active) : undefined}
              aria-label={`Run a command in ${projectName}`}
              value={text}
              placeholder={scripts[0]?.command ?? "npm run dev"}
              onChange={(event) => {
                setText(event.target.value);
                setPicked(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  if (!entries.length) return;
                  event.preventDefault();
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  setPicked((active + step + entries.length) % entries.length);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  run(current, event.metaKey || event.ctrlKey);
                } else if (event.key === "Tab" && current && !current.typed && !event.shiftKey) {
                  event.preventDefault();
                  setText(current.command);
                  setPicked(null);
                } else if (event.key === "Escape" && text) {
                  event.preventDefault();
                  event.stopPropagation();
                  setText("");
                  setPicked(null);
                }
              }}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
            />
            <button
              type="button"
              className="dst-promptrun"
              disabled={!current}
              aria-label="Run command"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(current, false)}
            >
              <CornerDownLeftIcon aria-hidden="true" />
            </button>
          </div>

          {!ready ? (
            <ScriptSkeleton rows={3} />
          ) : (
            <>
              {(found > 0 || text.trim()) && (
                <div className="dst-label">
                  <span>{text.trim() ? "Run" : "Scripts in this project"}</span>
                  {found > 0 && !text.trim() && (
                    <small className="dst-count">{plural(found, "script")}</small>
                  )}
                </div>
              )}
              {entries.length > 0 && (
                <ul
                  ref={listRef}
                  id={listId}
                  role="listbox"
                  aria-label="Commands"
                  className="dst-card dst-completions"
                  data-dock-scroll
                >
                  {entries.map((entry, index) => (
                    <li key={entry.key} role="presentation" className="dst-completion-row">
                      <div
                        id={optionId(index)}
                        role="option"
                        aria-selected={index === active}
                        className="dst-completion"
                        onMouseEnter={() => setPicked(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => run(entry, false)}
                      >
                        <code title={entry.command}>{entry.label}</code>
                        <span>{entry.hint}</span>
                        {index === active && <Kbd>⏎</Kbd>}
                      </div>
                      <button
                        type="button"
                        className="dst-completion-save"
                        aria-label={`Save ${entry.script?.name ?? entry.command} as a preset`}
                        title={`Keep as a preset and run it (${saveModifier}+Enter)`}
                        onClick={() => run(entry, true)}
                      >
                        <BookmarkPlusIcon aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {found === 0 && !text.trim() && (
                <p className="dst-sub dst-empty-note">
                  No scripts found in this project. Type any command, like <code>npm run dev</code>.
                </p>
              )}
            </>
          )}
          <ul id={hintId} className="dst-keys" aria-label="Command shortcuts">
            <li>
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              <span>Choose</span>
            </li>
            <li>
              <Kbd>⏎</Kbd>
              <span>Run once</span>
            </li>
            <li>
              <Kbd>{saveModifier}</Kbd>
              <Kbd>⏎</Kbd>
              <span>Keep as a preset and run</span>
            </li>
            <li>
              <Kbd>Tab</Kbd>
              <span>Edit first</span>
            </li>
          </ul>
        </div>

        <StartFooterActions directory={directory} onNewTerminal={onNewTerminal} onAdd={onAdd} />
      </Rise>
    </section>
  );
}
