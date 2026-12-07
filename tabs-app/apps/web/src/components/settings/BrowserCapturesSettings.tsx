import type { DesktopBridge, DesktopBrowserCaptureFile } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Camera,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Eye,
  RefreshCw,
  Search,
  Trash2,
  Video,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useConfirm } from "../../hooks/useConfirm";
import { formatDayAwareTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SegmentedControl } from "../ui/segmented-control";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsPageTitle, SettingsSubheading } from "./SettingsLayout";
import { maintenanceBytes } from "./WorkspaceMaintenanceView";
import { BrowserCapturePreviewDialog } from "./BrowserCapturePreviewDialog";

const PAGE_SIZE = 20;
const RECENT_COUNT = 3;
const captureRowGrid = "@min-[40rem]:grid-cols-[minmax(0,1fr)_8rem_5rem_5rem]";
const emptyCaptures: readonly DesktopBrowserCaptureFile[] = [];
const FILTERS = [
  { value: "all", label: "All captures" },
  { value: "screenshot", label: "Screenshots" },
  { value: "recording", label: "Recordings" },
] as const;
type CaptureFilter = (typeof FILTERS)[number]["value"];
const sortOptions = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "largest", label: "Largest first" },
  { value: "name", label: "Name A–Z" },
] as const;
type CaptureSort = (typeof sortOptions)[number]["value"];

function captureKey(file: DesktopBrowserCaptureFile): string {
  return file.exportId ?? file.name;
}

function captureLocation(file: DesktopBrowserCaptureFile): string {
  return file.folder ?? "Tabs browser captures";
}

export function BrowserCapturesSettings({
  bridge,
  navigation,
}: {
  bridge: Pick<
    DesktopBridge,
    | "listBrowserCaptures"
    | "getBrowserCapturePreviewUrl"
    | "openBrowserCapture"
    | "deleteBrowserCaptures"
  >;
  navigation?: { open: boolean; onOpen: () => void; onBack: () => void };
}) {
  const query = useQuery({
    queryKey: ["desktop-browser-captures"],
    queryFn: () => bridge.listBrowserCaptures(),
  });
  const { confirm, confirmDialog } = useConfirm();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<CaptureFilter>("all");
  const [sort, setSort] = useState<CaptureSort>("newest");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<DesktopBrowserCaptureFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selectButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const selectionId = useId();
  const backButton = useRef<HTMLButtonElement>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const previewOpener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const libraryOpen = navigation?.open ?? true;
  useEffect(() => {
    if (libraryOpen && backButton.current) {
      wasOpen.current = true;
      backButton.current.focus();
    } else if (!libraryOpen && wasOpen.current) {
      wasOpen.current = false;
      browseButton.current?.focus();
    }
  }, [libraryOpen]);

  const captures = query.data ?? emptyCaptures;
  const totalBytes = captures.reduce((total, file) => total + file.sizeBytes, 0);
  const matching = useMemo(() => {
    const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return captures
      .filter((file) => {
        if (filter !== "all" && file.kind !== filter) return false;
        const searchable = `${file.name} ${captureLocation(file)}`.toLocaleLowerCase();
        return words.every((word) => searchable.includes(word));
      })
      .sort((a, b) => {
        if (sort === "largest") return b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name);
        if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true });
        return sort === "oldest"
          ? a.createdAt.localeCompare(b.createdAt)
          : b.createdAt.localeCompare(a.createdAt);
      });
  }, [captures, filter, search, sort]);
  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const start = currentPage * PAGE_SIZE;
  const visible = libraryOpen
    ? matching.slice(start, start + PAGE_SIZE)
    : captures.slice(0, RECENT_COUNT);
  const selectedFiles = captures.filter((file) => selected.has(captureKey(file)));
  const selectedBytes = selectedFiles.reduce((total, file) => total + file.sizeBytes, 0);
  const allVisibleSelected =
    visible.length > 0 && visible.every((file) => selected.has(captureKey(file)));
  const someVisibleSelected = visible.some((file) => selected.has(captureKey(file)));
  const busy = deleting || query.isFetching;
  const resetFilterSelection = () => {
    setPage(0);
    setSelected(new Set());
  };
  const finishSelection = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const toggleFiles = (files: readonly DesktopBrowserCaptureFile[], checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const file of files) {
        if (checked) next.add(captureKey(file));
        else next.delete(captureKey(file));
      }
      return next;
    });
  };

  const removeSelected = async () => {
    if (busy || !selectedFiles.length) return;
    setDeleting(true);
    let completed = false;
    try {
      const count = selectedFiles.length;
      const label = count === 1 ? "browser capture" : "browser captures";
      const approved = await confirm(
        `Permanently delete ${count} ${label} (${maintenanceBytes(selectedBytes)}) from their saved locations? Links to these files will stop working.`,
      );
      if (!approved) return;
      setMessage("");
      setError("");
      const result = await bridge.deleteBrowserCaptures(selectedFiles.map(captureKey));
      finishSelection();
      const { deletedCount, deletedBytes } = result;
      setMessage(
        deletedCount
          ? `Deleted ${deletedCount} ${deletedCount === 1 ? "capture" : "captures"} and freed ${maintenanceBytes(deletedBytes)}.`
          : "No captures were deleted.",
      );
      setError(result.errors.join(" "));
      await query.refetch();
      completed = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete the selected captures.");
    } finally {
      setDeleting(false);
      if (completed)
        requestAnimationFrame(() => {
          const button = selectButton.current;
          (button && !button.disabled ? button : refreshButton.current)?.focus();
        });
    }
  };

  const openCapture = async (key: string) => {
    setError("");
    try {
      await bridge.openBrowserCapture(key);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open this capture.");
    }
  };
  const loadPreview = bridge.getBrowserCapturePreviewUrl;
  const showCapture = (file: DesktopBrowserCaptureFile, opener: HTMLButtonElement) => {
    if (loadPreview) {
      previewOpener.current = opener;
      setPreview(file);
    } else {
      void openCapture(captureKey(file));
    }
  };

  const inventoryLabel = `${captures.length} ${captures.length === 1 ? "capture" : "captures"} · ${maintenanceBytes(totalBytes)}`;

  return (
    <section aria-label="Browser captures" className="@container space-y-4">
      {libraryOpen ? (
        <header className="space-y-3">
          {navigation ? (
            <Button
              ref={backButton}
              variant="ghost"
              size="sm"
              onClick={() => {
                finishSelection();
                navigation.onBack();
              }}
            >
              <ArrowLeft aria-hidden="true" /> Worktrees &amp; Storage
            </Button>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <SettingsPageTitle>Browser captures</SettingsPageTitle>
              <p className="text-sm text-muted-foreground tabular-nums">{inventoryLabel}</p>
            </div>
            <Button
              ref={refreshButton}
              size="sm"
              variant="outline"
              aria-label="Refresh browser captures"
              disabled={busy}
              onClick={() => {
                setError("");
                void query.refetch();
              }}
            >
              <RefreshCw aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </header>
      ) : (
        <SettingsSubheading
          title="Browser captures"
          description={captures.length ? `${inventoryLabel} total` : undefined}
          className="flex-wrap items-center gap-y-2"
          headerAction={
            <Button ref={browseButton} variant="outline" size="sm" onClick={navigation?.onOpen}>
              Browse all captures <ArrowRight aria-hidden="true" />
            </Button>
          }
        />
      )}
      <div aria-busy={busy}>
        {libraryOpen && captures.length > 0 ? (
          <div className="space-y-3 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-[1_1_12rem]">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label="Search browser captures"
                  placeholder="Search name or folder"
                  className="h-10 w-full ps-9"
                  value={search}
                  disabled={deleting}
                  onChange={(event) => {
                    setSearch(event.currentTarget.value);
                    resetFilterSelection();
                  }}
                />
              </div>
              <Button
                ref={selectButton}
                size="sm"
                variant={selecting ? "secondary" : "outline"}
                disabled={deleting || (!selecting && matching.length === 0)}
                className="h-10 sm:h-10"
                onClick={() => (selecting ? finishSelection() : setSelecting(true))}
              >
                <CheckSquare aria-hidden="true" /> {selecting ? "Done" : "Select"}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="Capture type"
                size="sm"
                className="flex-wrap"
                value={filter}
                options={
                  deleting ? FILTERS.map((option) => ({ ...option, disabled: true })) : FILTERS
                }
                onValueChange={(value) => {
                  setFilter(value);
                  resetFilterSelection();
                }}
              />
              <Select
                value={sort}
                disabled={deleting}
                onValueChange={(value) => {
                  if (value) {
                    setSort(value);
                    setPage(0);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label="Sort captures" className="w-36">
                  <SelectValue>
                    {sortOptions.find((option) => option.value === sort)?.label}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {sortOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
        ) : null}
        {visible.length > 0 ? (
          <div
            className={cn(
              libraryOpen && "overflow-hidden rounded-surface border border-border bg-card",
            )}
          >
            {libraryOpen && selecting ? (
              <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/50 px-4 py-2.5">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={allVisibleSelected}
                    indeterminate={!allVisibleSelected && someVisibleSelected}
                    disabled={busy}
                    onCheckedChange={(checked) => toggleFiles(visible, checked === true)}
                  />
                  Select this page
                </label>
                <span role="status" className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {selectedFiles.length > 0
                    ? `${selectedFiles.length} selected · ${maintenanceBytes(selectedBytes)}`
                    : "0 selected"}
                </span>
                <Button
                  variant={selectedFiles.length > 0 ? "destructive" : "outline"}
                  size="sm"
                  disabled={!selectedFiles.length || busy}
                  onClick={() => void removeSelected()}
                >
                  <Trash2 aria-hidden="true" />
                  Delete selected
                </Button>
              </div>
            ) : null}
            {libraryOpen ? (
              <div
                aria-hidden="true"
                className={cn(
                  "hidden gap-4 border-b border-border bg-muted/25 px-4 py-2.5 text-xs font-medium text-muted-foreground @min-[40rem]:grid",
                  captureRowGrid,
                )}
              >
                <span>Name</span>
                <span>Saved</span>
                <span className="text-end">Size</span>
              </div>
            ) : null}
            <ul
              aria-label="Saved browser captures"
              className={
                libraryOpen ? "divide-y divide-border" : "grid gap-3 @min-[36rem]:grid-cols-3"
              }
            >
              {visible.map((file) => {
                const label = file.kind === "screenshot" ? "Screenshot" : "Recording";
                const Icon = file.kind === "screenshot" ? Camera : Video;
                const key = captureKey(file);
                const location = captureLocation(file);
                const accessibleName = file.folder ? `${file.name} in ${file.folder}` : file.name;
                const action = loadPreview ? "Preview" : "Open";
                const size = maintenanceBytes(file.sizeBytes);
                const date = formatDayAwareTimestamp(file.createdAt, "locale");
                const fullDate = new Date(file.createdAt).toLocaleString();
                if (!libraryOpen) {
                  return (
                    <li key={key} className="min-w-0">
                      <Button
                        variant="outline"
                        data-shape="tile"
                        className="flex h-auto w-full min-w-0 items-center justify-start gap-3 bg-card px-3 py-3 text-start sm:h-auto"
                        aria-label={`${action} ${accessibleName}`}
                        onClick={(event) => showCapture(file, event.currentTarget)}
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-tile)] bg-muted text-foreground">
                          <Icon aria-hidden="true" className="size-4.5" />
                        </span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block truncate text-sm font-semibold" title={file.name}>
                            {file.name}
                          </span>
                          <span className="block truncate text-xs font-normal text-muted-foreground">
                            <time dateTime={file.createdAt} title={fullDate}>
                              {formatRelativeTimeLabel(file.createdAt)}
                            </time>{" "}
                            · {size}
                          </span>
                          <span
                            className="block truncate text-xs font-normal text-muted-foreground"
                            title={location}
                          >
                            {location}
                          </span>
                        </span>
                        <ChevronRight
                          aria-hidden="true"
                          className="shrink-0 text-muted-foreground"
                        />
                      </Button>
                    </li>
                  );
                }
                const Details = selecting ? "label" : "div";
                const inputId = `${selectionId}-${encodeURIComponent(key)}`;
                const checked = selecting && selected.has(key);
                return (
                  <li
                    key={key}
                    className={cn(
                      "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 py-2.5",
                      captureRowGrid,
                      checked && "bg-muted/60",
                    )}
                  >
                    <Details
                      {...(selecting ? { htmlFor: inputId } : {})}
                      className={cn(
                        "flex min-w-0 items-center gap-3",
                        selecting && !busy && "cursor-pointer",
                      )}
                    >
                      {selecting ? (
                        <Checkbox
                          id={inputId}
                          aria-label={`Select ${accessibleName}`}
                          checked={checked}
                          disabled={busy}
                          onCheckedChange={(checked) => toggleFiles([file], checked === true)}
                        />
                      ) : null}
                      <span className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-tile)] bg-muted text-muted-foreground">
                        <Icon aria-hidden="true" className="size-4" />
                        <span className="sr-only">{label}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold" title={file.name}>
                          {file.name}
                        </span>
                        <span
                          className="block truncate text-xs text-muted-foreground"
                          title={location}
                        >
                          {location}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground @min-[40rem]:hidden">
                          <time dateTime={file.createdAt} title={fullDate}>
                            {date}
                          </time>{" "}
                          · {size}
                        </span>
                      </span>
                    </Details>
                    <time
                      dateTime={file.createdAt}
                      title={fullDate}
                      className="hidden text-xs text-muted-foreground tabular-nums @min-[40rem]:block"
                    >
                      {date}
                    </time>
                    <span className="hidden text-end text-xs text-muted-foreground tabular-nums @min-[40rem]:block">
                      {size}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={deleting}
                      aria-label={`${action} ${accessibleName}`}
                      className="justify-self-end"
                      onClick={(event) => showCapture(file, event.currentTarget)}
                    >
                      {loadPreview ? (
                        <Eye aria-hidden="true" />
                      ) : (
                        <ArrowUpRight aria-hidden="true" />
                      )}{" "}
                      {action}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {libraryOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
                <p role="status" className="text-xs text-muted-foreground tabular-nums">
                  {start + 1}–{start + visible.length} of {matching.length}
                </p>
                {pageCount > 1 ? (
                  <div className="flex max-w-full flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label="Previous page"
                      disabled={currentPage === 0 || busy}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      <ChevronLeft aria-hidden="true" /> Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label="Next page"
                      disabled={currentPage + 1 >= pageCount || busy}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next <ChevronRight aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : query.isPending ? (
          <p role="status" className="px-4 py-4 text-sm text-muted-foreground">
            Loading browser captures…
          </p>
        ) : !query.error ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">
            {captures.length
              ? "No captures match your search or filter."
              : "No screenshots or recordings saved by Tabs."}
          </p>
        ) : null}
      </div>
      {message ? (
        <p role="status" className="wrap-anywhere border-t border-border px-4 py-3 text-sm">
          {message}
        </p>
      ) : null}
      {error || query.error ? (
        <p
          role="alert"
          className="wrap-anywhere border-t border-border px-4 py-3 text-sm text-destructive"
        >
          {error || query.error?.message}
        </p>
      ) : null}
      {confirmDialog}
      {preview && loadPreview ? (
        <BrowserCapturePreviewDialog
          key={captureKey(preview)}
          file={preview}
          location={captureLocation(preview)}
          opener={previewOpener}
          load={() => loadPreview(captureKey(preview))}
          openFile={() => bridge.openBrowserCapture(captureKey(preview))}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </section>
  );
}
