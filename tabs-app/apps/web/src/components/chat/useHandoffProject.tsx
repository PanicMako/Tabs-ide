import type { ProjectId, ThreadHandoffOption, ThreadHandoffProjectChoice } from "@tabs/contracts";
import { useEffect, useMemo, useState } from "react";

export interface UseHandoffProjectResult {
  readonly projectChoices: ReadonlyArray<ThreadHandoffProjectChoice>;
  readonly needsProjectSelection: boolean;
  readonly selectedProjectId: ProjectId | undefined;
  readonly setSelectedProjectId: (projectId: ProjectId | undefined) => void;
  readonly effectiveProjectId: ProjectId | undefined;
  readonly isProjectReady: boolean;
}

export function useHandoffProject(
  option: ThreadHandoffOption | undefined,
  initialProjectId?: ProjectId,
  isScratch = false,
): UseHandoffProjectResult {
  const projectChoices = useMemo<ReadonlyArray<ThreadHandoffProjectChoice>>(
    () => option?.projectChoices ?? [],
    [option],
  );

  const needsProjectSelection =
    !isScratch && option !== undefined && option.reason === null && option.projectId === null;

  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | undefined>(
    initialProjectId,
  );

  useEffect(() => {
    if (isScratch || option === undefined) {
      setSelectedProjectId(undefined);
      return;
    }
    if (option.projectId !== null) {
      setSelectedProjectId(option.projectId);
      return;
    }
    if (initialProjectId !== undefined && projectChoices.some((c) => c.id === initialProjectId)) {
      setSelectedProjectId(initialProjectId);
      return;
    }
    if (projectChoices.length === 1) {
      setSelectedProjectId(projectChoices[0]?.id);
      return;
    }
    setSelectedProjectId((current) =>
      current !== undefined && projectChoices.some((c) => c.id === current) ? current : undefined,
    );
  }, [initialProjectId, isScratch, option, projectChoices]);

  const effectiveProjectId = isScratch
    ? undefined
    : option?.projectId !== null && option?.projectId !== undefined
      ? option.projectId
      : selectedProjectId;

  const isProjectReady =
    option !== undefined &&
    option.reason === null &&
    (isScratch || effectiveProjectId !== undefined);

  return {
    projectChoices,
    needsProjectSelection,
    selectedProjectId,
    setSelectedProjectId,
    effectiveProjectId,
    isProjectReady,
  };
}
