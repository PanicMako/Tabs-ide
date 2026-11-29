import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EnvironmentId, ProjectId, WorktreeLayoutCommand } from "@tabs/contracts";

import { environmentApi } from "~/connection/environmentApiRegistry";
import { projectWorkspaceFoldersQueryOptions } from "~/lib/projectReactQuery";
import {
  WORKTREE_LAYOUT_COMMAND_TITLE,
  WorktreeLayoutCommandText,
} from "../chat/WorktreeLayoutApproval";
import { Button } from "../ui/button";
import "./quiet-list.css";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./WorkspaceGroup";

export function ProjectWorktreeLayoutSettings({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly projectId: ProjectId;
}) {
  const queryClient = useQueryClient();
  const folders = useQuery(projectWorkspaceFoldersQueryOptions({ environmentId, projectId }));
  const declared = folders.data?.declaresWorktreeLayout === true;
  const key = ["workspace", "layoutCommands", environmentId, projectId] as const;
  const layout = useQuery({
    queryKey: key,
    enabled: declared,
    retry: false,
    queryFn: async () => {
      const api = await environmentApi(environmentId);
      return api.workspace.layoutCommands({ projectId });
    },
  });
  const save = useMutation({
    mutationFn: async (command: WorktreeLayoutCommand) => {
      const api = await environmentApi(environmentId);
      return api.workspace.approveLayoutCommands({
        projectId,
        approvals: [{ kind: command.kind, command: command.approved ? null : command.command }],
      });
    },
    onSuccess: (result) => queryClient.setQueryData(key, result),
    onError: () => void layout.refetch(),
  });

  if (!declared) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Worktree layout</CardTitle>
        <CardDescription>
          Commands from <code>tabs.json</code> or <code>t3.json</code> run on this project’s
          environment with your permissions. An approval applies to the command text shown here.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {layout.isPending && (
          <p role="status" className="quiet-list-meta">
            Loading commands…
          </p>
        )}
        {layout.isError && (
          <div className="flex items-center justify-between gap-2">
            <p role="alert" className="text-xs text-destructive">
              {layout.error.message}
            </p>
            <Button size="xs" variant="outline" onClick={() => void layout.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {layout.data?.commands.length === 0 && (
          <p className="quiet-list-meta">No layout commands are declared for this project.</p>
        )}
        {layout.data?.commands.map((command) => (
          <div className="space-y-2" key={command.kind}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="quiet-list-label">{WORKTREE_LAYOUT_COMMAND_TITLE[command.kind]}</p>
                <p className="quiet-list-meta" role="status">
                  {command.approved ? "Approved" : "Needs approval"}
                </p>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={save.isPending || layout.isFetching}
                aria-label={`${command.approved ? "Revoke approval of" : "Approve"} the ${command.kind} command`}
                onClick={() => save.mutate(command)}
              >
                {command.approved ? "Revoke" : "Approve"}
              </Button>
            </div>
            <WorktreeLayoutCommandText command={command} />
          </div>
        ))}
        {save.isError && (
          <p role="alert" className="text-xs text-destructive">
            {save.error.message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
