import { useId, useState, type ReactNode } from "react";
import { useT } from "../../i18n/I18nProvider";
import { isElectron } from "../../env";
import { SettingsNavIcon, type SettingsNavIconKind } from "./SettingsNavIcon";
import { searchSettings, type SettingSearchEntry } from "./settingsSearch";
import "./SettingsNavigation.css";

export type SettingsPageId = SettingsNavIconKind;

export const SETTINGS_NAV_GROUPS = [
  {
    id: "preferences",
    label: "Make it yours",
    items: [
      { id: "general", label: "General" },
      { id: "notifications", label: "Notifications" },
      { id: "themes", label: "Themes" },
      { id: "quick-actions", label: "Quick Actions" },
      { id: "terminal-commands", label: "Terminal Commands" },
      { id: "startup-animation", label: "Animations" },
    ],
  },
  {
    id: "intelligence",
    label: "Agent desk",
    items: [
      { id: "providers", label: "Providers" },
      { id: "agent-plugins", label: "Agent plugins" },
      { id: "teammates", label: "Teammates" },
      { id: "usage", label: "Usage & Limits" },
    ],
  },
  {
    id: "workspace",
    label: "Workbench",
    items: [
      { id: "workspace", label: "Workspace" },
      { id: "source-control", label: "Source Control" },
      { id: "maintenance", label: "Worktrees & Storage" },
      { id: "connections", label: "Remote Machines" },
      { id: "profiles", label: "Browser Profiles" },
      { id: "devices", label: "Devices" },
      { id: "keybindings", label: "Keybindings" },
    ],
  },
  {
    id: "support",
    label: "Inside Tabs",
    items: [
      { id: "diagnostics", label: "Diagnostics" },
      { id: "documentation", label: "Documentation" },
      { id: "labs", label: "Labs" },
      { id: "about", label: "About" },
    ],
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  items: ReadonlyArray<{ id: SettingsPageId; label: string }>;
}>;

export const SETTINGS_NAV: ReadonlyArray<{ id: SettingsPageId; label: string }> =
  SETTINGS_NAV_GROUPS.flatMap((group) => [...group.items]);

export function SettingsNavigation({
  activeSection,
  onSelect,
  onSelectSetting,
  reducedMotion,
  notificationBadge,
}: {
  activeSection: SettingsPageId;
  onSelect: (section: SettingsPageId) => void;
  onSelectSetting?: (entry: SettingSearchEntry) => void;
  reducedMotion: boolean;
  notificationBadge?: ReactNode;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState(-1);
  const resultsId = useId();
  const searching = query.trim().length !== 0;
  const results = searchSettings(query, t, isElectron);
  const select = (index: number) => {
    const result = results[index];
    if (!result) return;
    setQuery("");
    setSelection(-1);
    onSelectSetting?.(result.entry);
  };
  return (
    <nav
      data-slot="settings-nav"
      data-settings-icon-motion={reducedMotion ? "off" : "on"}
      aria-label={t("Settings pages")}
      className="settings-navigation"
    >
      {onSelectSetting && (
        <div className="settings-nav-search">
          <input
            type="search"
            role="combobox"
            aria-label={t("Search settings")}
            aria-autocomplete="list"
            aria-expanded={searching}
            aria-controls={searching ? resultsId : undefined}
            aria-activedescendant={results[selection] ? `${resultsId}-${selection}` : undefined}
            placeholder={t("Search settings…")}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setSelection(-1);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && searching) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
                setSelection(-1);
              } else if (event.key === "Enter" && results.length > 0) {
                event.preventDefault();
                select(Math.max(0, selection));
              } else if (
                results.length > 0 &&
                (event.key === "ArrowDown" || event.key === "ArrowUp")
              ) {
                event.preventDefault();
                const next =
                  selection < 0
                    ? event.key === "ArrowDown"
                      ? 0
                      : results.length - 1
                    : (selection + (event.key === "ArrowDown" ? 1 : -1) + results.length) %
                      results.length;
                setSelection(next);
                document
                  .getElementById(`${resultsId}-${next}`)
                  ?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
          {searching && (
            <ul
              id={resultsId}
              className="settings-navigation-items"
              role="listbox"
              aria-label={t("Matching settings")}
            >
              {results.map(({ entry, title }, index) => (
                <li
                  id={`${resultsId}-${index}`}
                  key={entry.id}
                  role="option"
                  aria-selected={selection === index}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(index)}
                  className="settings-nav-search-option"
                >
                  <span>{title}</span>
                  <small>
                    {t(SETTINGS_NAV.find((item) => item.id === entry.section)?.label ?? "")}
                  </small>
                </li>
              ))}
            </ul>
          )}
          {searching && results.length === 0 && (
            <p role="status" className="py-2 text-xs text-muted-foreground">
              {t("No matching settings.")}
            </p>
          )}
        </div>
      )}
      {!searching &&
        SETTINGS_NAV_GROUPS.map((group) => (
          <div
            key={group.id}
            className="settings-navigation-group"
            role="group"
            aria-labelledby={`settings-nav-${group.id}`}
          >
            <h2 id={`settings-nav-${group.id}`} className="settings-navigation-heading">
              {t(group.label)}
            </h2>
            <ul className="settings-navigation-items">
              {group.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    data-settings-nav-item={item.id}
                    aria-current={activeSection === item.id ? "page" : undefined}
                    onClick={() => onSelect(item.id)}
                  >
                    <SettingsNavIcon kind={item.id} className="size-5 shrink-0" />
                    <span className="settings-navigation-label">{t(item.label)}</span>
                    {item.id === "notifications" && activeSection !== item.id
                      ? notificationBadge
                      : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
    </nav>
  );
}
