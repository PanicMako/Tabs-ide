import type { ReactNode } from "react";
import { useT } from "../../i18n/I18nProvider";
import { SettingsNavIcon, type SettingsNavIconKind } from "./SettingsNavIcon";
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
  reducedMotion,
  notificationBadge,
}: {
  activeSection: SettingsPageId;
  onSelect: (section: SettingsPageId) => void;
  reducedMotion: boolean;
  notificationBadge?: ReactNode;
}) {
  const t = useT();
  return (
    <nav
      data-slot="settings-nav"
      data-settings-icon-motion={reducedMotion ? "off" : "on"}
      aria-label={t("Settings pages")}
      className="settings-navigation"
    >
      {SETTINGS_NAV_GROUPS.map((group) => (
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
