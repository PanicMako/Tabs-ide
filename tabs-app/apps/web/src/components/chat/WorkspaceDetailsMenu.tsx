import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";
import { useRef } from "react";

import { useT } from "../../i18n/I18nProvider";
import { updateClientSettings, useWorkspaceDetailsVisibility } from "../../state/settings";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  isDefaultWorkspaceDetails,
  RESET_WORKSPACE_DETAILS,
  setWorkspaceDetailItem,
  WORKSPACE_DETAILS,
} from "./workspaceDetails";

export function WorkspaceDetailsMenu({ inSettings = false }: { inSettings?: boolean }) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const dismissedByEscape = useRef(false);
  const visibility = useWorkspaceDetailsVisibility();
  const enabled = WORKSPACE_DETAILS.filter((item) => visibility[item.id]).length;
  const count = t("{enabled} of {total} on", { enabled, total: WORKSPACE_DETAILS.length });
  return (
    <Menu
      onOpenChange={(open, details) => {
        if (open) dismissedByEscape.current = false;
        else if (details.reason === "escape-key") dismissedByEscape.current = true;
      }}
      onOpenChangeComplete={(open) => {
        const focused = document.activeElement;
        if (
          !open &&
          dismissedByEscape.current &&
          (focused === document.body || popup.current?.contains(focused))
        ) {
          trigger.current?.focus({ preventScroll: true });
        }
      }}
    >
      {inSettings ? (
        <MenuTrigger
          ref={trigger}
          render={
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-between sm:w-40"
              aria-label={t("Thread details, {count}", { count })}
            />
          }
        >
          {count}
          <ChevronDownIcon aria-hidden="true" />
        </MenuTrigger>
      ) : (
        <MenuTrigger
          ref={trigger}
          render={
            <button
              type="button"
              aria-label={t("Show in thread details")}
              title={t("Show in thread details")}
              className="workspace-action-icon-button focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <SlidersHorizontalIcon aria-hidden="true" className="size-4" />
        </MenuTrigger>
      )}
      <MenuPopup
        ref={popup}
        align="end"
        aria-label={t("Show in thread details")}
        finalFocus={trigger}
      >
        <MenuGroup>
          <MenuGroupLabel>{t("Show in thread details")}</MenuGroupLabel>
          {WORKSPACE_DETAILS.map((detail) => (
            <MenuCheckboxItem
              key={detail.id}
              checked={visibility[detail.id]}
              onCheckedChange={(checked) =>
                updateClientSettings((settings) => ({
                  ...settings,
                  threadDetailsItems: setWorkspaceDetailItem(settings, detail, checked),
                }))
              }
              closeOnClick={false}
            >
              {t(detail.label)}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem
          disabled={isDefaultWorkspaceDetails(visibility)}
          onClick={() =>
            updateClientSettings((settings) => ({ ...settings, ...RESET_WORKSPACE_DETAILS }))
          }
        >
          {t("Reset to default")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
