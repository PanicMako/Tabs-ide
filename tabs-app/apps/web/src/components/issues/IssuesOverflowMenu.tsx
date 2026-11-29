import { EllipsisIcon } from "lucide-react";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { isIssuesLayoutId, type IssuesLayoutId } from "./issuesLayoutPreference";
import type { IssueWorkspaceModel } from "./useIssueWorkspace";

const LAYOUT_LABELS: Record<IssuesLayoutId, string> = { folio: "Folio", triage: "Triage" };

/** The `⋯` menu shared by the Folio and Triage layouts. Layout choice lives only here. */
export function IssuesOverflowMenu({
  model,
  layout,
  onLayoutChange,
}: {
  model: IssueWorkspaceModel;
  layout: IssuesLayoutId;
  onLayoutChange: (layout: IssuesLayoutId) => void;
}) {
  const { scope } = model;
  return (
    <Menu>
      <MenuTrigger
        ref={model.refs.trackerSettingsButton}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="More issue actions"
            data-slot="issues-overflow"
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup
        align="end"
        className="min-w-52"
        finalFocus={() =>
          document.querySelector<HTMLElement>('[data-slot="issue-url-row"] input') ?? true
        }
      >
        <MenuItem disabled={!scope} onClick={model.toggleLink}>
          Open by URL
        </MenuItem>
        <MenuItem onClick={model.toggleTrackerSettings}>
          {model.managedTrackers
            ? "Issue tracker settings"
            : model.linear
              ? "Manage Linear"
              : "Connect Linear"}
        </MenuItem>
        <MenuItem
          disabled={model.trackers.isFetching || model.list.isFetching}
          onClick={model.refresh}
        >
          Refresh issues
        </MenuItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Layout</MenuGroupLabel>
          <MenuRadioGroup
            value={layout}
            onValueChange={(value) => {
              if (isIssuesLayoutId(value)) onLayoutChange(value);
            }}
          >
            {(Object.keys(LAYOUT_LABELS) as IssuesLayoutId[]).map((id) => (
              <MenuRadioItem key={id} value={id}>
                {LAYOUT_LABELS[id]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
