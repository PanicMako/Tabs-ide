import { useVcsBranch } from "../hooks/useVcsBranch";
import { threadHoverCardRows, type ThreadHoverCardInput } from "./threadHoverCard.logic";

/** The full title and the few facts you want before opening a thread, shown on hover. */
export function ThreadHoverCard({
  title,
  checkoutCwd = null,
  environmentId,
  inWorktree,
  tags,
  ...input
}: {
  title: string;
  checkoutCwd?: string | null | undefined;
  environmentId?: string | undefined;
  inWorktree?: boolean | undefined;
  tags?: readonly string[] | undefined;
} & ThreadHoverCardInput) {
  const status = useVcsBranch(checkoutCwd, environmentId);
  const checkout =
    status?.isRepo === false && inWorktree
      ? "Worktree unavailable"
      : status?.isRepo === true
        ? (status.refName ?? "Detached HEAD")
        : (status?.refName ?? input.branch);
  const rows = [
    ...threadHoverCardRows({
      ...input,
      branch: inWorktree ? checkout : (input.branch ?? checkout),
    }),
  ];
  if (!inWorktree && checkout && input.branch && checkout !== input.branch) {
    rows.splice(rows.findIndex((row) => row.label === "Branch") + 1, 0, {
      label: "Checked out",
      value: checkout,
    });
  }
  return (
    <div className="flex max-w-72 min-w-0 flex-col gap-2 py-1 text-left">
      <div className="text-xs leading-snug font-medium break-words whitespace-normal [font-family:var(--font-row,var(--font-sans))]">
        {title}
      </div>
      {rows.length > 0 && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs [font-family:var(--font-ui-meta,var(--font-sans))]">
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd
                className={`m-0 truncate ${row.label === "Branch" || row.label === "Checked out" ? "font-mono" : ""}`}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {tags && tags.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0" aria-label="Tags">
          {tags.map((tag) => (
            <li
              key={tag}
              className="max-w-full truncate rounded-small border border-border/50 px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]"
            >
              {tag}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
