import type {
  EnvironmentId,
  IssueScopeRef,
  IssueTemplate,
  NativeApi,
  ProjectId,
} from "@tabs/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useGsapEnter } from "../../hooks/useGsapSurface";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { IssueForm, type IssueFields } from "./IssueForm";
import { Failure, TrackerSelect } from "./IssueControls";
import { IssueDetailView, type IssuePresentation } from "./IssueDetailView";
import { ProjectIssueTrackerSettings } from "./ProjectIssueTrackerSettings";
import { issueTrackerFailureMessage } from "./issueTrackerSettings";
import { trackerName } from "./issueLogic";
import type { IssueApi, IssueWorkspaceModel } from "./useIssueWorkspace";

function NewIssue({
  api,
  scope,
  environmentId,
  pending,
  error,
  onCancel,
  onCreate,
}: {
  api: NativeApi;
  scope: IssueScopeRef;
  environmentId: EnvironmentId;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onCreate: (fields: IssueFields) => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState<{ template?: IssueTemplate } | null>(null);
  const choices = useQuery({
    queryKey: ["issue-templates", environmentId, scope],
    queryFn: () => api.issues.templates(scope),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const openExternal = useMutation({
    mutationFn: (url: string) => api.shell.openExternal(url),
  });
  const options = choices.data;
  const hasTemplates =
    Boolean(options?.templates.length) || Boolean(options?.externalTemplates?.length);
  const showForm = draft !== null || (options?.blankIssuesEnabled === true && !hasTemplates);
  const canStartBlank =
    options?.blankIssuesEnabled === true || (scope.tracker === "gitlab" && choices.isError);
  useEffect(() => {
    if (!showForm) heading.current?.focus();
  }, [showForm]);

  return (
    <section aria-labelledby={titleId} className="overflow-y-auto p-5">
      <h3 id={titleId} ref={heading} tabIndex={-1} className="mb-4 font-semibold">
        {scope.tracker === "linear"
          ? `New issue in ${scope.scope}`
          : `New ${trackerName(scope.tracker)} issue`}
      </h3>
      {showForm ? (
        <div className="grid gap-3">
          {draft?.template && (
            <p className="text-sm text-muted-foreground">Template · {draft.template.name}</p>
          )}
          <Failure error={error} />
          <IssueForm
            api={api.issues}
            environmentId={environmentId}
            scope={scope}
            {...(draft?.template ? { initial: draft.template } : {})}
            submitLabel="Create issue"
            pending={pending}
            onCancel={onCancel}
            onSave={onCreate}
          />
        </div>
      ) : (
        <div className="grid gap-3">
          {choices.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading issue templates…
            </p>
          )}
          <Failure error={choices.error} onRetry={() => void choices.refetch()} />
          <Failure error={openExternal.error} />
          {options && hasTemplates && (
            <>
              <h4 className="text-sm font-medium">Choose a template</h4>
              <ul className="grid gap-2">
                {options.templates.map((template) => (
                  <li key={template.key}>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto min-h-14 w-full rounded-control px-3 py-2.5 text-left whitespace-normal sm:h-auto sm:px-3 flex-col items-start justify-center gap-1"
                      onClick={() => setDraft({ template })}
                    >
                      <span className="min-w-0 break-words text-sm font-medium [font-family:var(--font-row,var(--font-sans))]">
                        {template.name}
                      </span>
                      {template.about && (
                        <span className="min-w-0 break-words text-xs font-normal leading-snug text-muted-foreground [font-family:var(--font-supporting,var(--font-sans))]">
                          {template.about}
                        </span>
                      )}
                    </Button>
                  </li>
                ))}
                {options.externalTemplates?.map((template) => (
                  <li key={template.url}>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto min-h-14 w-full rounded-control px-3 py-2.5 text-left whitespace-normal sm:h-auto sm:px-3 justify-between gap-3"
                      disabled={openExternal.isPending}
                      onClick={() => openExternal.mutate(template.url)}
                    >
                      <span className="grid min-w-0 gap-1 text-left">
                        <span className="min-w-0 break-words text-sm font-medium [font-family:var(--font-row,var(--font-sans))]">
                          {template.name}
                        </span>
                        <span className="min-w-0 break-words text-xs font-normal leading-snug text-muted-foreground [font-family:var(--font-supporting,var(--font-sans))]">
                          {template.about ? `${template.about} · ` : ""}
                          Opens in {trackerName(scope.tracker)}
                        </span>
                      </span>
                      <ArrowUpRightIcon aria-hidden="true" className="shrink-0" />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {options && !hasTemplates && (
            <p className="text-sm text-muted-foreground">
              This tracker requires a template to create an issue. No templates are available.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            {canStartBlank && (
              <Button type="button" variant="outline" onClick={() => setDraft({})}>
                Blank issue
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ChooseIssueTeam({
  options,
  onChoose,
  onCancel,
}: {
  options: readonly { value: string; label: string }[];
  onChoose: (team: string) => void;
  onCancel: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => heading.current?.focus(), []);
  return (
    <section aria-labelledby={titleId} className="grid content-start gap-3 overflow-y-auto p-5">
      <h3 id={titleId} ref={heading} tabIndex={-1} className="font-semibold">
        Choose a team for the new issue
      </h3>
      <TrackerSelect
        label="New issue team"
        value=""
        options={[{ value: "", label: "Select a team" }, ...options]}
        onChange={(team) => {
          if (team) onChoose(team);
        }}
      />
      <Button type="button" variant="ghost" className="justify-self-end" onClick={onCancel}>
        Cancel
      </Button>
    </section>
  );
}

function LinearSettings({
  api,
  projectId,
  connected,
  onSaved,
  onCancel,
}: {
  api: IssueApi;
  projectId: ProjectId;
  connected: IssueScopeRef | undefined;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [team, setTeam] = useState(connected?.scope ?? "");
  const [token, setToken] = useState("");
  const save = useMutation({
    gcTime: 0,
    mutationFn: (disconnect: boolean) =>
      api.connectLinear({
        projectId,
        connection: disconnect ? null : { token: token.trim(), team: team.trim() },
      }),
    onSuccess: () => {
      setToken("");
      onSaved();
    },
  });
  return (
    <form
      className="grid max-w-xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (team.trim() && token.trim() && !save.isPending) save.mutate(false);
      }}
    >
      <h3 className="font-semibold">{connected ? "Manage Linear connection" : "Connect Linear"}</h3>
      <label htmlFor={`${id}-team`} className="grid gap-1.5 text-sm">
        Team key
        <Input
          id={`${id}-team`}
          value={team}
          maxLength={64}
          onChange={(event) => setTeam(event.target.value)}
          required
        />
      </label>
      <label htmlFor={`${id}-key`} className="grid gap-1.5 text-sm">
        Linear API key
        <Input
          id={`${id}-key`}
          type="password"
          value={token}
          maxLength={4096}
          autoComplete="off"
          onChange={(event) => setToken(event.target.value)}
          required
        />
      </label>
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {issueTrackerFailureMessage(
            save.error,
            "Could not update the project Linear connection.",
          )}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {connected && (
          <Button
            type="button"
            variant="outline"
            onClick={() => save.mutate(true)}
            disabled={save.isPending}
          >
            Disconnect
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={save.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || !token.trim() || !team.trim()}>
          Save connection
        </Button>
      </div>
    </form>
  );
}

/** Cross-fades the editorial pane whenever its key changes (a different issue or section). */
function PaneFrame({ children }: { children: ReactNode }) {
  const enter = useGsapEnter<HTMLDivElement>("panel");
  return (
    <div ref={enter} className="issue-pane-frame" data-slot="issue-pane-frame">
      {children}
    </div>
  );
}

/** Right-hand pane shared by every Issues layout: detail, create, tracker settings, or empty state. */
export function IssueSidePanel({
  model,
  presentation = "classic",
}: {
  model: IssueWorkspaceModel;
  presentation?: IssuePresentation;
}) {
  const content = renderSidePanel(model, presentation);
  if (presentation !== "editorial") return content;
  const { section, selected } = model;
  const frameKey = section ?? (selected ? JSON.stringify(selected) : "none");
  return <PaneFrame key={frameKey}>{content}</PaneFrame>;
}

function renderSidePanel(model: IssueWorkspaceModel, presentation: IssuePresentation) {
  const { props, api, section, selected, creationScope, linear } = model;
  if (section === "create" && creationScope) {
    return (
      <NewIssue
        key={`${creationScope.tracker}:${creationScope.host}:${creationScope.scope}`}
        api={api}
        scope={creationScope}
        environmentId={props.environmentId}
        pending={model.create.isPending}
        error={model.create.error}
        onCancel={model.closeCreation}
        onCreate={model.createIssue}
      />
    );
  }
  if (section === "create" && model.allLinearTeams) {
    return (
      <ChooseIssueTeam
        options={model.teamOptions}
        onChoose={model.chooseCreationTeam}
        onCancel={model.closeCreation}
      />
    );
  }
  if (section === "binding") {
    return (
      <ProjectIssueTrackerSettings
        api={api}
        environmentId={props.environmentId}
        projectId={props.projectId}
        onChanged={model.onTrackerChanged}
        onClose={model.closeTrackerSettings}
        onManageLegacy={linear ? model.openLinearSettings : undefined}
      />
    );
  }
  if (section === "linear") {
    return (
      <section aria-label="Linear connection" className="overflow-y-auto p-5">
        <LinearSettings
          api={api.issues}
          projectId={props.projectId}
          connected={linear}
          onCancel={model.closeTrackerSettings}
          onSaved={model.onLinearSaved}
        />
      </section>
    );
  }
  if (selected) {
    return (
      <IssueDetailView
        key={`${selected.tracker}:${selected.host}:${selected.scope}:${selected.key}`}
        selected={selected}
        queryKey={model.queryKey}
        api={api}
        props={props}
        onBack={model.backFromDetail}
        presentation={presentation}
      />
    );
  }
  return (
    <p className="hidden items-center justify-center p-5 text-sm text-muted-foreground md:flex">
      Select an issue to view details.
    </p>
  );
}
