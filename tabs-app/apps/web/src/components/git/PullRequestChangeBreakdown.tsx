import type { NativeApi, PullRequestRef } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import {
  resolveWorkingTreeChangeBreakdown,
  type ChangeBreakdown,
  type LineCounts,
  type WorkingTreeLineCounts,
} from "./changeBreakdownCounts";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const FILE_KINDS = [
  ["code", "Code"],
  ["tests", "Tests"],
  ["mocks", "Mocks"],
  ["generated", "Generated"],
  ["docs", "Docs"],
] as const satisfies ReadonlyArray<readonly [keyof ChangeBreakdown, string]>;

type BreakdownSource = {
  api?: NativeApi | null | undefined;
  environmentId?: string | undefined;
  reference: PullRequestRef;
};

function useChangeBreakdown({ api, environmentId, reference }: BreakdownSource, enabled: boolean) {
  return useQuery({
    queryKey: [
      "environment",
      environmentId ?? "primary",
      "git",
      "pull-request-change-breakdown",
      reference,
    ],
    queryFn: async () =>
      (api ?? (await environmentApi(environmentId))).pullRequests.getChangeBreakdown(reference),
    enabled: enabled && api !== null,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function PullRequestDiffStat({
  additions,
  deletions,
  className,
}: {
  additions?: number | undefined;
  deletions?: number | undefined;
  className?: string | undefined;
}) {
  if (additions === undefined && deletions === undefined) return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 tabular-nums [font-family:var(--font-ui-meta,var(--font-sans))]",
        className,
      )}
    >
      {additions === undefined ? null : (
        <>
          <span className="sr-only">
            {additions.toLocaleString()} {additions === 1 ? "addition" : "additions"}
          </span>
          <span aria-hidden="true" className="text-diff-addition">
            +{additions.toLocaleString()}
          </span>
        </>
      )}
      {deletions === undefined ? null : (
        <>
          <span className="sr-only">
            {deletions.toLocaleString()} {deletions === 1 ? "deletion" : "deletions"}
          </span>
          <span aria-hidden="true" className="text-diff-deletion">
            −{deletions.toLocaleString()}
          </span>
        </>
      )}
    </span>
  );
}

export function PullRequestChangeBreakdownTooltip({
  children,
  totals,
  breakdown,
  api,
  environmentId,
  reference,
  eager = false,
}: {
  children: ReactElement;
  totals?: LineCounts | undefined;
  breakdown?: ChangeBreakdown | undefined;
  api?: NativeApi | null | undefined;
  environmentId?: string | undefined;
  reference: PullRequestRef | null;
  eager?: boolean;
}) {
  if (breakdown && totals) {
    return (
      <LineChangeBreakdownTooltip breakdown={breakdown} totals={totals}>
        {children}
      </LineChangeBreakdownTooltip>
    );
  }
  return reference && api !== null ? (
    <ChangeBreakdownTooltip
      api={api}
      reference={reference}
      environmentId={environmentId}
      eager={eager}
      totals={totals}
    >
      {children}
    </ChangeBreakdownTooltip>
  ) : (
    children
  );
}

function ChangeBreakdownTooltip({
  children,
  totals,
  eager,
  ...source
}: BreakdownSource & {
  children: ReactElement;
  totals?: LineCounts | undefined;
  eager: boolean;
}) {
  const [open, setOpen] = useState(false);
  const breakdown = useChangeBreakdown(source, eager || open);
  return (
    <Tooltip onOpenChange={setOpen}>
      <TooltipTrigger render={children} />
      {breakdown.data ? (
        <TooltipPopup side="bottom">
          <BreakdownTable breakdown={breakdown.data} totals={totals} />
        </TooltipPopup>
      ) : breakdown.isLoading ? (
        <TooltipPopup side="bottom">Loading change breakdown…</TooltipPopup>
      ) : null}
    </Tooltip>
  );
}

export function PullRequestChangeBreakdownStat({
  additions,
  deletions,
  className,
  breakdown,
  ...source
}: Omit<BreakdownSource, "reference"> & {
  reference: PullRequestRef | null;
  additions?: number | undefined;
  deletions?: number | undefined;
  className?: string | undefined;
  eager?: boolean;
  breakdown?: ChangeBreakdown | undefined;
}) {
  const stat = (
    <PullRequestDiffStat additions={additions} deletions={deletions} className={className} />
  );
  if (!(additions || deletions)) return stat;
  const totals =
    additions === undefined || deletions === undefined ? undefined : { additions, deletions };
  const trigger = (
    <span
      tabIndex={0}
      className="inline-flex rounded-control focus-visible:outline-2 focus-visible:outline-ring"
    >
      {stat}
    </span>
  );
  if (!breakdown && (!source.reference || source.api === null)) return stat;
  return (
    <PullRequestChangeBreakdownTooltip {...source} breakdown={breakdown} totals={totals}>
      {trigger}
    </PullRequestChangeBreakdownTooltip>
  );
}

function LineChangeBreakdownTooltip({
  breakdown,
  totals,
  children,
}: {
  breakdown: ChangeBreakdown;
  totals: LineCounts;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup key={JSON.stringify(breakdown)} side="bottom">
        <BreakdownTable breakdown={breakdown} totals={totals} />
      </TooltipPopup>
    </Tooltip>
  );
}

export function WorkingTreeChangeBreakdown({
  workingTree,
  children,
}: {
  workingTree?: WorkingTreeLineCounts | undefined;
  children?: ReactElement;
}) {
  if (!workingTree) return children ?? null;
  const totals = { additions: workingTree.insertions, deletions: workingTree.deletions };
  const breakdown = resolveWorkingTreeChangeBreakdown(workingTree);
  if (children) {
    return breakdown ? (
      <LineChangeBreakdownTooltip breakdown={breakdown} totals={totals}>
        {children}
      </LineChangeBreakdownTooltip>
    ) : (
      children
    );
  }
  if (!(totals.additions || totals.deletions)) return null;
  return <PullRequestChangeBreakdownStat {...totals} reference={null} breakdown={breakdown} />;
}

export function PullRequestChangeBreakdownRows(source: BreakdownSource) {
  const { data } = useChangeBreakdown(source, true);
  if (!data || !FILE_KINDS.some(([kind]) => data[kind].additions || data[kind].deletions))
    return null;
  return <BreakdownTable breakdown={data} />;
}

function BreakdownTable({
  breakdown,
  totals,
}: {
  breakdown: ChangeBreakdown;
  totals?: LineCounts | undefined;
}) {
  return (
    <table
      aria-label="Changed lines by file type"
      className="border-separate border-spacing-x-3 text-xs [font-family:var(--font-ui-meta,var(--font-sans))]"
    >
      <thead className="sr-only">
        <tr>
          <th scope="col">File type</th>
          <th scope="col">Additions</th>
          <th scope="col">Deletions</th>
        </tr>
      </thead>
      <tbody>
        {FILE_KINDS.map(([kind, label]) => {
          const counts = breakdown[kind];
          return counts.additions || counts.deletions ? (
            <BreakdownRow key={kind} label={label} counts={counts} />
          ) : null;
        })}
      </tbody>
      {totals ? (
        <tfoot className="[&_th]:border-t [&_td]:border-t [&_th]:border-border [&_td]:border-border">
          <BreakdownRow label="Total" counts={totals} />
        </tfoot>
      ) : null}
    </table>
  );
}

function BreakdownRow({ label, counts }: { label: string; counts: LineCounts }) {
  return (
    <tr>
      <th scope="row" className="py-0.5 text-left font-normal">
        {label}
      </th>
      <td className="py-0.5 text-right text-diff-addition tabular-nums [font-family:var(--font-ui-meta,var(--font-sans))]">
        +{counts.additions.toLocaleString()}
      </td>
      <td className="py-0.5 text-right text-diff-deletion tabular-nums [font-family:var(--font-ui-meta,var(--font-sans))]">
        −{counts.deletions.toLocaleString()}
      </td>
    </tr>
  );
}
