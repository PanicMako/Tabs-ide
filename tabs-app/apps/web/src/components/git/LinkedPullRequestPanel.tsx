import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { useT } from "../../i18n/I18nProvider";
import type { PullRequestLinkTarget } from "../../lib/openPullRequestLink";
import { Button } from "../ui/button";
import { HostPullRequestDetail } from "./HostPullRequestsPanel";

export function LinkedPullRequestPanel({
  target,
  onBack,
}: {
  target: PullRequestLinkTarget;
  onBack?: (() => void) | undefined;
}) {
  const t = useT();
  const { environmentId, reference, projectName, url } = target;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (onBack) heading.current?.focus();
  }, [target, onBack]);

  const queryClient = useQueryClient();
  const api = useQuery({
    queryKey: ["companion-git-api", environmentId],
    queryFn: () => environmentApi(environmentId),
  });
  return (
    <section
      className="space-y-3 p-4"
      aria-label={t("Pull request details")}
      data-issue-environment={environmentId}
      data-issue-project={reference.projectId}
    >
      <h2
        ref={heading}
        tabIndex={-1}
        className="text-sm font-medium [font-family:var(--font-row,var(--font-sans))]"
      >
        {t("{projectName} · Pull request #{number}", { projectName, number: reference.number })}
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {onBack && (
          <Button size="sm" variant="ghost" onClick={onBack}>
            {t("Pull requests")}
          </Button>
        )}
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          data-link-target="system"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline [font-family:var(--font-ui-meta,var(--font-sans))]"
        >
          {t("Open in default browser")} <ExternalLinkIcon aria-hidden="true" className="size-3" />
        </a>
      </div>
      {api.isPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Connecting to project…")}
        </p>
      ) : api.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive-foreground">
            {t("Could not connect to this project.")}
          </p>
          <Button size="sm" variant="outline" onClick={() => void api.refetch()}>
            {t("Retry")}
          </Button>
        </div>
      ) : (
        <HostPullRequestDetail
          key={JSON.stringify([environmentId, reference])}
          api={api.data}
          {...reference}
          environmentId={environmentId}
          showHeading
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ["host-pull-requests"] })}
        />
      )}
    </section>
  );
}
