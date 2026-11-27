import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EnvironmentId, RepositoryIdentity } from "@tabs/contracts";
import { sourceControlRepositorySelector } from "@tabs/shared/sourceControl";
import { StarIcon } from "lucide-react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { Button } from "~/components/ui/button";

export function ProjectRepositoryStar({
  environmentId,
  identity,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly identity?: RepositoryIdentity | null | undefined;
}) {
  const repository = sourceControlRepositorySelector(identity);
  const supported =
    identity?.provider === "github" &&
    identity.canonicalKey.toLowerCase().startsWith("github.com/") &&
    repository !== null;
  const queryClient = useQueryClient();
  const queryKey = ["source-control", "starred", environmentId ?? null, repository] as const;
  const input = {
    host: "github.com",
    provider: "github",
    repository: repository ?? "",
  } as const;
  const query = useQuery({
    queryKey,
    enabled: supported,
    retry: false,
    queryFn: async () => (await environmentApi(environmentId)).sourceControl.starred(input),
  });
  const star = useMutation({
    mutationFn: async () => (await environmentApi(environmentId)).sourceControl.star(input),
    onSuccess: (starred) => queryClient.setQueryData(queryKey, starred),
  });
  if (!supported) return null;
  const failure = star.error ?? query.error;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="xs"
        disabled={query.isFetching || query.data === true || star.isPending}
        onClick={() => {
          if (query.isError) void query.refetch();
          else star.mutate();
        }}
      >
        <StarIcon aria-hidden="true" className={query.data ? "fill-current" : undefined} />
        <span aria-live="polite">
          {query.data
            ? "Starred on GitHub"
            : star.isPending
              ? "Starring…"
              : query.isFetching
                ? "Checking star…"
                : query.isError
                  ? "Check GitHub star"
                  : "Star on GitHub"}
        </span>
      </Button>
      {failure && (
        <p role="alert" className="text-xs text-destructive">
          {failure.message}
        </p>
      )}
    </div>
  );
}
