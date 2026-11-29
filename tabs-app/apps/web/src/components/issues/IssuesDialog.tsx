import { useQuery } from "@tanstack/react-query";
import { environmentApi } from "../../connection/environmentApiRegistry";
import type { NativeApi } from "@tabs/contracts";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Failure } from "./IssueControls";
import { ClassicIssuesLayout } from "./layouts/ClassicIssuesLayout";
import { FolioIssuesLayout } from "./layouts/FolioIssuesLayout";
import { TriageIssuesLayout } from "./layouts/TriageIssuesLayout";
import { useIssuesLayout, type IssuesLayoutId } from "./issuesLayoutPreference";
import { useIssueWorkspace, type IssuesDialogProps } from "./useIssueWorkspace";

/** Test-only: render the original layout, which people can no longer select. */
export type IssuesLayoutOverride = "classic";

function IssueWorkspace({
  props,
  api,
  layout,
  onLayoutChange,
  override,
}: {
  props: IssuesDialogProps;
  api: NativeApi;
  layout: IssuesLayoutId;
  onLayoutChange: (layout: IssuesLayoutId) => void;
  override: IssuesLayoutOverride | undefined;
}) {
  const model = useIssueWorkspace(props, api);
  if (override === "classic") return <ClassicIssuesLayout model={model} />;
  if (layout === "triage") {
    return <TriageIssuesLayout model={model} layout={layout} onLayoutChange={onLayoutChange} />;
  }
  return <FolioIssuesLayout model={model} layout={layout} onLayoutChange={onLayoutChange} />;
}

export function IssuesDialog({
  layoutOverride,
  ...props
}: IssuesDialogProps & { layoutOverride?: IssuesLayoutOverride }) {
  const [layout, setLayout] = useIssuesLayout();
  const classic = layoutOverride === "classic";
  const connection = useQuery({
    queryKey: ["issue-environment", props.environmentId],
    queryFn: () => environmentApi(props.environmentId),
    retry: false,
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup
        className={
          classic
            ? "h-[min(44rem,90dvh)] max-w-5xl overflow-hidden"
            : "h-[min(48rem,92dvh)] max-w-6xl overflow-hidden"
        }
      >
        {classic ? (
          <DialogHeader>
            <DialogTitle>Issues</DialogTitle>
            <DialogDescription>{props.projectName}</DialogDescription>
          </DialogHeader>
        ) : (
          <>
            <DialogTitle className="sr-only">Issues</DialogTitle>
            <DialogDescription className="sr-only">{props.projectName}</DialogDescription>
          </>
        )}
        <Failure error={connection.error} onRetry={() => void connection.refetch()} />
        {connection.isPending && (
          <p role="status" className="px-7 py-6 text-sm text-muted-foreground">
            Connecting to the project…
          </p>
        )}
        {connection.data && (
          <IssueWorkspace
            key={JSON.stringify([props.environmentId, props.projectId])}
            props={props}
            api={connection.data}
            layout={layout}
            onLayoutChange={setLayout}
            override={layoutOverride}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
