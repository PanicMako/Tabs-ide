import { useEffect, useState } from "react";
import { useT } from "../../i18n/I18nProvider";
import { isElectron } from "../../env";
import { useWindowControlsInset } from "../../hooks/useWindowControlsInset";
import {
  openLinkedPullRequestInCompanion,
  registerPullRequestLinkHost,
  resolvePullRequestLinkTarget,
  type PullRequestLinkTarget,
} from "../../lib/openPullRequestLink";
import { appAtomRegistry } from "../../state/atomRegistry";
import { projectsAtom } from "../../state/threads";
import { useWorkspaceShellStore } from "../../workspaceShellStore";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { LinkedPullRequestPanel } from "./LinkedPullRequestPanel";

export function PullRequestLinkHost() {
  const t = useT();
  const { style: titlebarStyle } = useWindowControlsInset(0);
  const [target, setTarget] = useState<PullRequestLinkTarget | null>(null);
  useEffect(() => {
    if (!isElectron) return;
    return registerPullRequestLinkHost((url, origin) => {
      const target = resolvePullRequestLinkTarget(
        url,
        appAtomRegistry.get(projectsAtom),
        origin,
        useWorkspaceShellStore.getState().session.activeProjectId,
      );
      if (!target) return false;
      if (!openLinkedPullRequestInCompanion(target)) setTarget(target);
      return true;
    });
  }, []);
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
    >
      <SheetPopup
        className="w-[min(88vw,820px)] max-w-[820px]"
        style={{ marginTop: titlebarStyle.minHeight }}
      >
        <SheetTitle className="sr-only">{t("Pull request details")}</SheetTitle>
        <div className="min-h-0 flex-1 overflow-auto pt-8">
          {target && <LinkedPullRequestPanel target={target} />}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
