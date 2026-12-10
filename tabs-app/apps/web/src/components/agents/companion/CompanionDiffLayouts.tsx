import { FileDiff, Virtualizer, type FileDiffMetadata } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ReviewDiffFileStat } from "@tabs/contracts";
import { openInPreferredEditor } from "~/editorPreferences";
import { readNativeApi } from "~/nativeApi";
import { resolvePathLinkTarget } from "~/terminal-links";
import { getRenderablePatch, resolveDiffThemeName, resolveFileDiffPath } from "~/lib/diffRendering";
import { DIFF_PANEL_UNSAFE_CSS } from "~/lib/diffSurfaceCss";
import { Button } from "~/components/ui/button";

export interface DiffViewOptions {
  split: boolean;
  wrap: boolean;
  theme: "light" | "dark";
  cwd: string | null;
}

export interface DiffFileStat {
  file: FileDiffMetadata;
  path: string;
  dir: string;
  name: string;
  additions: number;
  deletions: number;
}

type FileListing = Omit<DiffFileStat, "file">;
type FileLoader = {
  key: readonly unknown[];
  immutable: boolean;
  load: (file: ReviewDiffFileStat) => Promise<{ patch: string; truncated: boolean }>;
};

function listPath(path: string) {
  const slash = path.lastIndexOf("/");
  return { path, dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

const compareDiffPaths = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  .compare;

export function diffFileStats(files: ReadonlyArray<FileDiffMetadata>): DiffFileStat[] {
  return files
    .map((file) => {
      const path = resolveFileDiffPath(file);
      return {
        file,
        ...listPath(path),
        additions: file.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0),
        deletions: file.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0),
      };
    })
    .toSorted((left, right) => compareDiffPaths(left.path, right.path));
}

function fileKey(stat: DiffFileStat, theme: string) {
  return `${stat.file.cacheKey ?? `${stat.file.prevName ?? "none"}:${stat.file.name}`}:${theme}`;
}

function useOpenInEditor(cwd: string | null) {
  return useCallback(
    (path: string) => {
      const api = readNativeApi();
      if (!api) return;
      void openInPreferredEditor(api, cwd ? resolvePathLinkTarget(path, cwd) : path).catch(
        () => undefined,
      );
    },
    [cwd],
  );
}

/** One file with the diff library's own sticky header; clicking the title opens the editor. */
function RenderedFile({
  stat,
  options,
  onOpen,
}: {
  stat: DiffFileStat;
  options: DiffViewOptions;
  onOpen: (path: string) => void;
}) {
  return (
    <div
      data-diff-file-path={stat.path}
      className="cd-diff-file"
      onClickCapture={(event) => {
        const path = (event.nativeEvent as MouseEvent).composedPath?.() ?? [];
        if (path.some((node) => node instanceof Element && node.hasAttribute("data-title")))
          onOpen(stat.path);
      }}
    >
      <FileDiff
        fileDiff={stat.file}
        options={{
          diffStyle: options.split ? "split" : "unified",
          lineDiffType: "none",
          overflow: options.wrap ? "wrap" : "scroll",
          theme: resolveDiffThemeName(options.theme),
          themeType: options.theme,
          unsafeCSS: DIFF_PANEL_UNSAFE_CSS,
        }}
      />
    </div>
  );
}

/** A five block bar like a pull request's, sized to the file's share of changed lines. */
export function ChangeBar({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions;
  const added = total ? Math.round((additions / total) * 5) : 0;
  const removed = total ? Math.min(5 - added, Math.round((deletions / total) * 5)) : 0;
  return (
    <span className="cd-diff-bar" aria-hidden="true">
      {Array.from({ length: 5 }, (_, index) => (
        <i
          key={index}
          data-kind={index < added ? "add" : index < added + removed ? "del" : "none"}
        />
      ))}
    </span>
  );
}

function FileRow({
  stat,
  selected,
  onClick,
}: {
  stat: FileListing;
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="cd-diff-row"
      aria-current={selected ? "true" : undefined}
      title={stat.path}
      onClick={onClick}
    >
      <span className="cd-diff-row-path">
        <span className="cd-diff-row-name">{stat.name}</span>
        {stat.dir && <span className="cd-diff-row-dir">{stat.dir}</span>}
      </span>
      <span className="cd-diff-row-stat">
        <span className="cd-diff-add">+{stat.additions}</span>
        <span className="cd-diff-del">−{stat.deletions}</span>
      </span>
      <ChangeBar additions={stat.additions} deletions={stat.deletions} />
    </button>
  );
}

function DiffFilePatch({
  stat,
  options,
  loader,
  active,
  onOpen,
}: {
  stat: ReviewDiffFileStat;
  options: DiffViewOptions;
  loader: FileLoader;
  active: boolean;
  onOpen: (path: string) => void;
}) {
  const query = useQuery({
    queryKey: [...loader.key, stat.path, stat.previousPath],
    queryFn: () => loader.load(stat),
    enabled: active,
    staleTime: loader.immutable ? Infinity : 5_000,
    refetchInterval: active && !loader.immutable ? 15_000 : false,
  });
  const renderable = useMemo(
    () => getRenderablePatch(query.data?.patch, `companion-diff:${options.theme}`),
    [query.data?.patch, options.theme],
  );
  return (
    <>
      {query.data?.truncated && (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          This file exceeds the patch preview limit.
        </p>
      )}
      {renderable?.kind === "files" ? (
        renderable.files.map((file) => (
          <RenderedFile
            key={file.cacheKey ?? file.name}
            stat={{ ...stat, ...listPath(stat.path), file }}
            options={options}
            onOpen={onOpen}
          />
        ))
      ) : renderable?.kind === "raw" ? (
        <pre className="overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs">
          {renderable.text}
        </pre>
      ) : query.isError ? (
        <p role="alert" className="px-3 py-2 text-xs text-muted-foreground">
          Could not load {stat.path}.{" "}
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </p>
      ) : (
        <p
          role="status"
          className={
            !query.data
              ? "min-h-32 px-3 py-2 text-xs text-muted-foreground"
              : "px-3 py-2 text-xs text-muted-foreground"
          }
        >
          {query.data ? `No patch available for ${stat.path}.` : `Loading ${stat.path}…`}
        </p>
      )}
    </>
  );
}

function SplitView({
  stats,
  manifest,
  loader,
  options,
}: {
  stats: DiffFileStat[];
  manifest?: readonly ReviewDiffFileStat[];
  loader?: FileLoader;
  options: DiffViewOptions;
}) {
  const open = useOpenInEditor(options.cwd);
  const viewport = useRef<HTMLDivElement>(null);
  const manifestListing = useMemo(
    () =>
      manifest
        ?.map((stat) => ({ ...stat, ...listPath(stat.path) }))
        .toSorted((left, right) => compareDiffPaths(left.path, right.path)),
    [manifest],
  );
  const listing = manifestListing ?? stats;
  const [focused, setFocused] = useState<string | null>(null);
  const selected =
    focused && listing.some((stat) => stat.path === focused) ? focused : listing[0]?.path;
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [nearby, setNearby] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!manifest) return;
    const root = viewport.current?.querySelector(".cd-diff-stream");
    if (!root) return;
    const nearbyPaths = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        const arrived: string[] = [];
        for (const entry of entries) {
          const path = (entry.target as HTMLElement).dataset.diffFileSlot;
          if (!path) continue;
          if (entry.isIntersecting) {
            nearbyPaths.add(path);
            arrived.push(path);
          } else {
            nearbyPaths.delete(path);
          }
        }
        if (arrived.length > 0) {
          setSeen((current) =>
            arrived.every((path) => current.has(path))
              ? current
              : new Set([...current, ...arrived]),
          );
        }
        setNearby(new Set(nearbyPaths));
      },
      { root, rootMargin: "128px 0px" },
    );
    root.querySelectorAll("[data-diff-file-slot]").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [manifest]);
  const jump = (path: string) => {
    setFocused(path);
    const container = viewport.current?.querySelector<HTMLElement>(".cd-diff-stream");
    const target = [
      ...(container?.querySelectorAll<HTMLElement>(
        manifest ? "[data-diff-file-slot]" : "[data-diff-file-path]",
      ) ?? []),
    ].find((element) => (element.dataset.diffFileSlot ?? element.dataset.diffFilePath) === path);
    if (!container || !target) return;
    // Scroll only the diff column. scrollIntoView would also scroll every clipped ancestor,
    // including the panel frame, and push the whole panel out of view.
    const top =
      target.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop;
    container.scrollTo({ top: Math.max(0, top - 4), behavior: "instant" });
  };
  return (
    <div className="cd-diff-split">
      <nav className="cd-diff-split-list" aria-label="Changed files">
        {listing.map((stat) => (
          <FileRow
            key={stat.path}
            stat={stat}
            selected={stat.path === selected}
            onClick={() => jump(stat.path)}
          />
        ))}
      </nav>
      <div ref={viewport} className="cd-diff-split-main">
        <Virtualizer
          className="cd-diff-stream"
          config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
        >
          {manifestListing && loader
            ? manifestListing.map((stat) => {
                const active = stat.path === selected || nearby.has(stat.path);
                return (
                  <div key={stat.path} data-diff-file-slot={stat.path}>
                    {active || seen.has(stat.path) ? (
                      <DiffFilePatch
                        stat={stat}
                        options={options}
                        loader={loader}
                        active={active}
                        onOpen={open}
                      />
                    ) : (
                      <p className="min-h-32 px-3 py-2 font-mono text-xs text-muted-foreground">
                        {stat.path}
                      </p>
                    )}
                  </div>
                );
              })
            : stats.map((stat) => (
                <RenderedFile
                  key={fileKey(stat, options.theme)}
                  stat={stat}
                  options={options}
                  onOpen={open}
                />
              ))}
        </Virtualizer>
      </div>
    </div>
  );
}

/** The working tree's changes: the file list beside every file's diff. */
export function CompanionDiffLayout({
  files,
  manifest,
  loader,
  options,
}: {
  files?: ReadonlyArray<FileDiffMetadata>;
  manifest?: readonly ReviewDiffFileStat[];
  loader?: FileLoader;
  options: DiffViewOptions;
}) {
  const stats = useMemo(() => diffFileStats(files ?? []), [files]);
  return (
    <div className="cd-diff">
      <SplitView
        stats={stats}
        {...(manifest ? { manifest } : {})}
        {...(loader ? { loader } : {})}
        options={options}
      />
    </div>
  );
}
