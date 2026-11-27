import type { EnvironmentId, NativeApi, ProjectId } from "@tabs/contracts";

export async function startEnvironmentTriage(input: {
  readonly environmentId: EnvironmentId;
  readonly api: {
    readonly projects: Pick<NativeApi["projects"], "ensureScratch">;
    readonly server: Pick<NativeApi["server"], "prepareTriage">;
  };
  readonly connected: () => boolean;
  readonly stillViewing: () => boolean;
  readonly openDraft: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    prompt: string,
  ) => Promise<void>;
}): Promise<void> {
  const checkConnection = () => {
    if (!input.connected()) throw new Error("Triage connection is unavailable.");
  };
  checkConnection();
  const { prompt } = await input.api.server.prepareTriage();
  if (!input.stillViewing()) return;
  checkConnection();
  const { projectId } = await input.api.projects.ensureScratch();
  if (!input.stillViewing()) return;
  checkConnection();
  await input.openDraft(input.environmentId, projectId, prompt);
}
