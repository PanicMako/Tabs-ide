import {
  FILESYSTEM_METADATA_BATCH_LIMIT,
  FILESYSTEM_PATH_MAX_LENGTH,
  type FilesystemEntryMetadata,
  type ServerProviderSkill,
} from "@tabs/contracts";
import { DiffsHighlighter, getSharedHighlighter, SupportedLanguages } from "@pierre/diffs";
import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LightbulbIcon,
  MailIcon,
  Maximize2Icon,
  MessageSquareIcon,
  MessageSquareWarningIcon,
  OctagonAlertIcon,
  PresentationIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrapTextIcon,
  type LucideIcon,
} from "lucide-react";
import React, {
  Children,
  Suspense,
  isValidElement,
  use,
  useCallback,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Components, Options } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidPreview } from "./agents/companion/MermaidPreview";
import { Button } from "~/components/ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { openInPreferredEditor } from "../editorPreferences";
import { resolveDiffThemeName, type DiffThemeName } from "../lib/diffRendering";
import { fnv1a32 } from "../lib/diffRendering";
import {
  createIncrementalHighlightedDocument,
  highlightCodeToHast,
} from "../lib/incrementalHighlighting";
import { LRUCache } from "../lib/lruCache";
import { useAtomValue } from "@effect/atom-react";
import { clientSettingsAtom } from "../state/settings";
import { useTheme } from "../hooks/useTheme";
import { remarkGithubAlerts } from "../markdown-github-alerts";
import { createIncrementalMarkdownPlugin } from "../markdown-incremental";
import { mayContainChatMath, rehypeChatMath, remarkChatMath } from "../markdown-math";
import { environmentApi, isPrimaryEnvironment } from "../connection/environmentApiRegistry";
import { splitFilePathPosition } from "../filePathDisplay";
import {
  buildFileLinkParentSuffixByPath,
  extractMarkdownLinkHrefs,
  markdownFileLinkLabel,
  resolveMarkdownFileLinkTarget,
} from "@tabs/shared/markdownFileLinks";
import {
  codexArtifactTemplatePresentationLabel,
  type CodexArtifactTemplateKind,
} from "@tabs/client-runtime/codex-artifact-templates";
import { remarkCodexDirectives } from "@tabs/client-runtime/codex-markdown-directives";
import { readNativeApi } from "../nativeApi";
import { isWebUrl, openLinkFromEvent } from "../browserLinkTarget";
import { HighlightedCodeLines, toHtml } from "./chat/HighlightedCodeLines";
import { CHAT_FILE_TAG_CHIP_CLASS_NAME, FileTagChipContent } from "./chat/FileTagChip";
import { renderMarkdownSkillChildren } from "./chat/SkillInlineText";

class CodeHighlightErrorBoundary extends React.Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: ReactNode; children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

interface ChatMarkdownProps {
  text: string;
  cwd: string | undefined;
  environmentId?: string | undefined;
  isStreaming?: boolean;
  skills?: readonly ServerProviderSkill[] | undefined;
  renderImage?: boolean;
  /**
   * Lets a surface that knows what a link points at wrap it, as the pull request page does to
   * show a card on hover. Return the link itself, or a wrapper around it; null leaves it alone.
   */
  decorateLink?: ((href: string, link: ReactElement) => ReactElement | null) | undefined;
}

const CODE_FENCE_LANGUAGE_REGEX = /(?:^|\s)language-([^\s]+)/;
const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;
const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);
const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

/** GitHub alert presentations: note, tip, important, warning, caution */
const GITHUB_ALERT_PRESENTATIONS: Record<
  string,
  { label: string; Icon: typeof InfoIcon; borderClassName: string; titleClassName: string }
> = {
  note: {
    label: "Note",
    Icon: InfoIcon,
    borderClassName: "border-blue-500/70",
    titleClassName: "text-blue-600 dark:text-blue-400",
  },
  tip: {
    label: "Tip",
    Icon: LightbulbIcon,
    borderClassName: "border-emerald-500/70",
    titleClassName: "text-emerald-600 dark:text-emerald-400",
  },
  important: {
    label: "Important",
    Icon: MessageSquareWarningIcon,
    borderClassName: "border-purple-500/70",
    titleClassName: "text-purple-600 dark:text-purple-400",
  },
  warning: {
    label: "Warning",
    Icon: TriangleAlertIcon,
    borderClassName: "border-amber-500/70",
    titleClassName: "text-amber-600 dark:text-amber-500",
  },
  caution: {
    label: "Caution",
    Icon: OctagonAlertIcon,
    borderClassName: "border-red-500/70",
    titleClassName: "text-red-600 dark:text-red-400",
  },
};

function extractFenceLanguage(className: string | undefined): string {
  const match = className?.match(CODE_FENCE_LANGUAGE_REGEX);
  const raw = match?.[1] ?? "text";
  // Shiki doesn't bundle a gitignore grammar; ini is a close match (#685)
  return raw === "gitignore" ? "ini" : raw;
}

function nodeToPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => nodeToPlainText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeToPlainText(node.props.children);
  }
  return "";
}

function extractCodeBlock(
  children: ReactNode,
): { className: string | undefined; code: string } | null {
  const childNodes = Children.toArray(children);
  if (childNodes.length !== 1) {
    return null;
  }

  const onlyChild = childNodes[0];
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(onlyChild) ||
    onlyChild.type !== "code"
  ) {
    return null;
  }

  return {
    className: onlyChild.props.className,
    code: nodeToPlainText(onlyChild.props.children),
  };
}

function createHighlightCacheKey(code: string, language: string, themeName: DiffThemeName): string {
  return `${fnv1a32(code).toString(36)}:${code.length}:${language}:${themeName}`;
}

function estimateHighlightedSize(html: string, code: string): number {
  return Math.max(html.length * 2, code.length * 3);
}

function getHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    themes: [resolveDiffThemeName("dark"), resolveDiffThemeName("light")],
    langs: [language as SupportedLanguages],
    preferredHighlighter: "shiki-js",
  }).catch((err) => {
    highlighterPromiseCache.delete(language);
    if (language === "text") {
      // "text" itself failed — Shiki cannot initialize at all, surface the error
      throw err;
    }
    // Language not supported by Shiki — fall back to "text"
    return getHighlighterPromise("text");
  });
  highlighterPromiseCache.set(language, promise);
  return promise;
}

function MarkdownCodeBlock({
  code,
  language,
  viewToggle,
  children,
}: {
  code: string;
  language?: string;
  viewToggle?: ReactNode;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = useCallback(() => {
    if (typeof navigator === "undefined" || navigator.clipboard == null) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (copiedTimerRef.current != null) {
          clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 2000);
      })
      .catch(() => undefined);
  }, [code]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  const displayLanguage = language && language !== "text" ? language : "";
  const wrapLabel = wrapped ? "Disable line wrap" : "Wrap lines";
  const copyLabel = copied ? "Copied" : "Copy code";
  const maximizeLabel = "Maximize code block";

  return (
    <>
      <div
        className="chat-markdown-codeblock"
        data-language={displayLanguage || undefined}
        data-wrap={wrapped ? "true" : "false"}
      >
        <div data-chat-find-ignore className="chat-markdown-codeblock-header select-none">
          <span className="chat-markdown-codeblock-title">
            {displayLanguage && <span>{displayLanguage}</span>}
          </span>
          <div className="flex items-center gap-1" role="toolbar" aria-label="Code block actions">
            {viewToggle}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="chat-markdown-chrome-action"
                    aria-pressed={wrapped}
                    onClick={() => setWrapped((val) => !val)}
                    aria-label={wrapLabel}
                  />
                }
              >
                <WrapTextIcon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">{wrapLabel}</TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="chat-markdown-chrome-action"
                    onClick={() => setIsMaximized(true)}
                    aria-label={maximizeLabel}
                  />
                }
              >
                <Maximize2Icon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">{maximizeLabel}</TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="chat-markdown-chrome-action"
                    onClick={handleCopy}
                    aria-label={copyLabel}
                  />
                }
              >
                {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              </TooltipTrigger>
              <TooltipPopup side="top">{copyLabel}</TooltipPopup>
            </Tooltip>
          </div>
        </div>
        {children}
      </div>

      <Dialog open={isMaximized} onOpenChange={setIsMaximized}>
        <DialogPopup className="max-w-4xl w-[90vw] max-h-[85vh] flex flex-col p-4 sm:p-6">
          <DialogHeader className="p-0 pb-3 flex flex-row items-center justify-between">
            <DialogTitle className="text-sm font-mono">{displayLanguage || "Code"}</DialogTitle>
            <div className="flex items-center gap-1 pr-8">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="chat-markdown-chrome-action"
                aria-pressed={wrapped}
                onClick={() => setWrapped((val) => !val)}
                aria-label={wrapLabel}
              >
                <WrapTextIcon className="size-3" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="chat-markdown-chrome-action"
                onClick={handleCopy}
                aria-label={copyLabel}
              >
                {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              </Button>
            </div>
          </DialogHeader>
          <div
            data-wrap={wrapped ? "true" : "false"}
            className="chat-markdown-codeblock flex-1 overflow-auto rounded-md border border-border/70 bg-background/50 p-3"
          >
            {children}
          </div>
        </DialogPopup>
      </Dialog>
    </>
  );
}

interface SuspenseShikiCodeBlockProps {
  className: string | undefined;
  code: string;
  themeName: DiffThemeName;
  isStreaming: boolean;
}

interface UncachedShikiCodeBlockProps {
  code: string;
  language: string;
  themeName: DiffThemeName;
  cacheKey: string;
  isStreaming: boolean;
  preserveLines: boolean;
}

function UncachedShikiCodeBlock({
  code,
  language,
  themeName,
  cacheKey,
  isStreaming,
  preserveLines,
}: UncachedShikiCodeBlockProps) {
  const highlighter = use(getHighlighterPromise(language));
  const incrementalHighlight = useMemo(
    () =>
      preserveLines ? createIncrementalHighlightedDocument(highlighter, language, themeName) : null,
    [highlighter, preserveLines, language, themeName],
  );
  useEffect(() => () => incrementalHighlight?.dispose(), [incrementalHighlight]);
  const highlighted = useMemo(() => {
    try {
      if (incrementalHighlight) return incrementalHighlight(code);
      return preserveLines
        ? highlightCodeToHast(highlighter, code, language, themeName)
        : highlighter.codeToHtml(code, { lang: language, theme: themeName });
    } catch (error) {
      // Log highlighting failures for debugging while falling back to plain text
      console.warn(
        `Code highlighting failed for language "${language}", falling back to plain text.`,
        error instanceof Error ? error.message : error,
      );
      // If highlighting fails for this language, render as plain text
      return preserveLines
        ? highlightCodeToHast(highlighter, code, "text", themeName)
        : highlighter.codeToHtml(code, { lang: "text", theme: themeName });
    }
  }, [code, highlighter, incrementalHighlight, language, preserveLines, themeName]);

  useEffect(() => {
    if (!isStreaming) {
      const highlightedHtml = typeof highlighted === "string" ? highlighted : toHtml(highlighted);
      highlightedCodeCache.set(
        cacheKey,
        highlightedHtml,
        estimateHighlightedSize(highlightedHtml, code),
      );
    }
  }, [cacheKey, code, highlighted, isStreaming]);

  return typeof highlighted === "string" ? (
    <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: highlighted }} />
  ) : (
    <div className="chat-markdown-shiki">
      <HighlightedCodeLines root={highlighted} />
    </div>
  );
}

function SuspenseShikiCodeBlock({
  className,
  code,
  themeName,
  isStreaming,
}: SuspenseShikiCodeBlockProps) {
  const [hasStreamed, setHasStreamed] = useState(isStreaming);
  if (isStreaming && !hasStreamed) setHasStreamed(true);
  const language = extractFenceLanguage(className);
  const cacheKey = createHighlightCacheKey(code, language, themeName);
  // Once lines are mounted individually, keep that renderer when streaming
  // finishes so switching to cached HTML cannot clear an existing selection.
  const cachedHighlightedHtml =
    !isStreaming && !hasStreamed ? highlightedCodeCache.get(cacheKey) : null;

  if (cachedHighlightedHtml != null) {
    return (
      <div
        className="chat-markdown-shiki"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  return (
    <UncachedShikiCodeBlock
      code={code}
      language={language}
      themeName={themeName}
      cacheKey={cacheKey}
      isStreaming={isStreaming}
      preserveLines={isStreaming || hasStreamed}
    />
  );
}

function markdownFileApi(environmentId: string | undefined) {
  return isPrimaryEnvironment(environmentId) ? readNativeApi() : environmentApi(environmentId);
}

type ResolveMetadata = (entry: FilesystemEntryMetadata | null) => void;
const pendingMetadata = new Map<string | undefined, Map<string, ResolveMetadata[]>>();

async function flushMarkdownMetadata(
  environmentId: string | undefined,
  requests: Map<string, ResolveMetadata[]>,
) {
  pendingMetadata.delete(environmentId);
  const paths = [...requests.keys()];
  const api = await Promise.resolve()
    .then(() => markdownFileApi(environmentId))
    .catch(() => undefined);

  for (let offset = 0; offset < paths.length; offset += FILESYSTEM_METADATA_BATCH_LIMIT) {
    const batch = paths.slice(offset, offset + FILESYSTEM_METADATA_BATCH_LIMIT);
    const result = await Promise.resolve()
      .then(() => api?.filesystem?.getMetadata?.({ paths: batch }))
      .catch(() => undefined);
    for (const [index, path] of batch.entries()) {
      for (const resolve of requests.get(path) ?? []) {
        resolve(result?.entries[index] ?? null);
      }
    }
  }
}

function requestMarkdownMetadata(environmentId: string | undefined, path: string) {
  return new Promise<FilesystemEntryMetadata | null>((resolve) => {
    let requests = pendingMetadata.get(environmentId);
    if (!requests) {
      const pending = new Map<string, ResolveMetadata[]>();
      pendingMetadata.set(environmentId, pending);
      queueMicrotask(() => void flushMarkdownMetadata(environmentId, pending));
      requests = pending;
    }
    const resolvers = requests.get(path);
    if (resolvers) resolvers.push(resolve);
    else requests.set(path, [resolve]);
  });
}

function MarkdownFileLink({
  targetPath,
  environmentId,
  label,
  theme,
  ...props
}: Omit<React.ComponentProps<"a">, "children"> & {
  targetPath: string;
  environmentId: string | undefined;
  label: string;
  theme: "light" | "dark";
}) {
  const { path } = splitFilePathPosition(targetPath);
  const [metadata, setMetadata] = useState<{
    path: string;
    environmentId: string | undefined;
    entry: FilesystemEntryMetadata | null;
  }>();
  useEffect(() => {
    if (path.length === 0 || path.length > FILESYSTEM_PATH_MAX_LENGTH) return;
    let active = true;
    void requestMarkdownMetadata(environmentId, path).then((entry) => {
      if (active) setMetadata({ path, environmentId, entry });
    });
    return () => {
      active = false;
    };
  }, [environmentId, path]);
  const entry =
    metadata?.path === path && metadata.environmentId === environmentId ? metadata.entry : null;
  const kind = entry?.kind === "other" ? undefined : entry?.kind;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            {...props}
            className={cn(
              CHAT_FILE_TAG_CHIP_CLASS_NAME,
              "cursor-pointer no-underline select-text inline-flex",
              props.className,
            )}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void (async () => {
                const api = await markdownFileApi(environmentId);
                if (api) await openInPreferredEditor(api, targetPath);
              })().catch((error) => console.warn("Unable to open file in editor.", error));
            }}
          >
            <FileTagChipContent
              path={path.replaceAll("\\", "/")}
              label={label}
              theme={theme}
              kind={kind}
              selectable
            />
          </a>
        }
      />
      <TooltipPopup
        side="top"
        className="max-w-[min(40rem,calc(100vw-2rem))] font-mono text-[11px] leading-tight"
      >
        <div className="overflow-x-auto whitespace-nowrap [scrollbar-color:color-mix(in_srgb,var(--contrast-border)_78%,transparent)_transparent] [scrollbar-width:thin]">
          {targetPath}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function MarkdownMermaidCodeBlock({
  code,
  dark,
  fallback,
}: {
  code: string;
  dark: boolean;
  fallback: ReactNode;
}) {
  const [showCode, setShowCode] = useState(false);
  const sourceRevealRef = useCallback((element: HTMLPreElement | null) => {
    if (!element) return;
    const onBeforeMatch = () => setShowCode(true);
    element.addEventListener("beforematch", onBeforeMatch);
    return () => element.removeEventListener("beforematch", onBeforeMatch);
  }, []);
  const toggleLabel = showCode ? "Show diagram" : "Show code";

  return (
    <MarkdownCodeBlock
      code={code}
      language="mermaid"
      viewToggle={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="chat-markdown-chrome-action"
                aria-pressed={showCode}
                onClick={() => setShowCode((value) => !value)}
                aria-label={toggleLabel}
              />
            }
          >
            {showCode ? <WorkflowIcon className="size-3" /> : <CodeIcon className="size-3" />}
          </TooltipTrigger>
          <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
        </Tooltip>
      }
    >
      {showCode ? (
        fallback
      ) : (
        <>
          <MermaidPreview text={code} dark={dark} fallback={fallback} />
          <pre ref={sourceRevealRef} hidden data-chat-find-fold>
            {code}
          </pre>
        </>
      )}
    </MarkdownCodeBlock>
  );
}

const ARTIFACT_TEMPLATE_ICON_BY_KIND = {
  document: FileTextIcon,
  presentation: PresentationIcon,
  spreadsheet: FileSpreadsheetIcon,
  site: GlobeIcon,
  "google-docs": FileTextIcon,
  "google-slides": PresentationIcon,
  "google-sheets": FileSpreadsheetIcon,
  image: ImageIcon,
  email: MailIcon,
  slack: MessageSquareIcon,
} satisfies Record<CodexArtifactTemplateKind, LucideIcon>;

function CodexArtifactTemplateCard({
  artifactKind,
  displayName,
  skillName,
}: {
  artifactKind: CodexArtifactTemplateKind;
  displayName: string;
  skillName: string;
}) {
  const Icon = ARTIFACT_TEMPLATE_ICON_BY_KIND[artifactKind];
  const presentationLabel = codexArtifactTemplatePresentationLabel(artifactKind);
  return (
    <div
      role="group"
      aria-label={`${displayName} template`}
      data-chat-markdown-artifact-template
      data-artifact-kind={artifactKind}
      data-skill-name={skillName}
      className="my-[0.65rem] flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card/60 px-3 py-2.5 text-foreground shadow-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground shadow-xs">
          <Icon aria-hidden className="size-5" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">{displayName}</div>
          <div className="text-xs text-muted-foreground">{presentationLabel}</div>
        </div>
      </div>
    </div>
  );
}

function ChatMarkdown({
  text,
  cwd,
  environmentId,
  isStreaming = false,
  renderImage = true,
  skills,
  decorateLink,
}: ChatMarkdownProps) {
  const { resolvedTheme } = useTheme();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const parentSuffixByPath = useMemo(() => {
    const paths = extractMarkdownLinkHrefs(text).flatMap((href) => {
      const hasProtocol = href.split(/[/?#]/, 1)[0]?.includes(":");
      const target = hasProtocol ? null : resolveMarkdownFileLinkTarget(href, cwd);
      return target ? [splitFilePathPosition(target).path] : [];
    });
    return buildFileLinkParentSuffixByPath(paths);
  }, [cwd, text]);
  const markdownComponents = useMemo<Components>(
    () => ({
      ...(!renderImage
        ? {
            img: ({ alt }: { alt?: string | undefined }) => (alt ? <span>{alt}</span> : null),
          }
        : {}),
      ...(skills?.length
        ? ({
            p({ node: _node, children, ...props }) {
              return (
                <p {...props}>{renderMarkdownSkillChildren(children, { skills, environmentId })}</p>
              );
            },
            li({ node: _node, children, ...props }) {
              return (
                <li {...props}>
                  {renderMarkdownSkillChildren(children, { skills, environmentId })}
                </li>
              );
            },
          } satisfies Components)
        : {}),
      div({ node: _node, children, ...props }) {
        const record = props as Record<string, unknown>;
        if (record["data-codex-artifact-template"] === "true") {
          const artifactKind = record["data-artifact-kind"];
          const displayName = record["data-display-name"];
          const skillName = record["data-skill-name"];
          if (
            typeof artifactKind === "string" &&
            artifactKind in ARTIFACT_TEMPLATE_ICON_BY_KIND &&
            typeof displayName === "string" &&
            typeof skillName === "string"
          ) {
            return (
              <CodexArtifactTemplateCard
                artifactKind={artifactKind as CodexArtifactTemplateKind}
                displayName={displayName}
                skillName={skillName}
              />
            );
          }
        }
        return <div {...props}>{children}</div>;
      },
      blockquote({ node: _node, children, ...props }) {
        const alertType = String(
          (props as Record<string, unknown>)["data-alert"] ??
            (props as Record<string, unknown>)["dataAlert"] ??
            "",
        );
        const alert = GITHUB_ALERT_PRESENTATIONS[alertType];
        if (!alert) {
          return <blockquote {...props}>{children}</blockquote>;
        }
        return (
          <div
            role="note"
            className={cn(
              "my-2 rounded-r-md border-l-2 pl-3 py-1.5 bg-muted/30 text-foreground/90",
              alert.borderClassName,
            )}
          >
            <p
              className={cn(
                "flex items-center gap-1.5 font-medium text-xs mb-1",
                alert.titleClassName,
              )}
            >
              <alert.Icon aria-hidden className="size-3.5 shrink-0" />
              {alert.label}
            </p>
            <div className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0">{children}</div>
          </div>
        );
      },
      a({ node: _node, href, children, ...props }) {
        const targetPath = resolveMarkdownFileLinkTarget(href, cwd);
        if (!targetPath) {
          const link = (
            <a
              {...props}
              href={href}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (!href || !isWebUrl(href)) return;
                event.preventDefault();
                event.stopPropagation();
                openLinkFromEvent(href, event);
              }}
            >
              {children}
            </a>
          );
          return (href ? decorateLink?.(href, link) : null) ?? link;
        }

        const label = markdownFileLinkLabel(
          targetPath,
          typeof children === "string" ? children : undefined,
          parentSuffixByPath,
        );

        return (
          <MarkdownFileLink
            {...props}
            href={href}
            targetPath={targetPath}
            environmentId={environmentId}
            label={label}
            theme={resolvedTheme === "light" ? "light" : "dark"}
          />
        );
      },
      pre({ node: _node, children, ...props }) {
        const codeBlock = extractCodeBlock(children);
        if (!codeBlock) {
          return <pre {...props}>{children}</pre>;
        }

        const language = extractFenceLanguage(codeBlock.className);

        // A finished mermaid block is drawn; while it streams, or if it cannot be drawn, it stays code.
        const highlighted = (
          <CodeHighlightErrorBoundary fallback={<pre {...props}>{children}</pre>}>
            <Suspense fallback={<pre {...props}>{children}</pre>}>
              <SuspenseShikiCodeBlock
                className={codeBlock.className}
                code={codeBlock.code}
                themeName={diffThemeName}
                isStreaming={isStreaming}
              />
            </Suspense>
          </CodeHighlightErrorBoundary>
        );
        if (language === "mermaid" && !isStreaming) {
          return (
            <MarkdownMermaidCodeBlock
              code={codeBlock.code}
              dark={resolvedTheme === "dark"}
              fallback={highlighted}
            />
          );
        }

        return (
          <MarkdownCodeBlock code={codeBlock.code} language={language}>
            <CodeHighlightErrorBoundary fallback={<pre {...props}>{children}</pre>}>
              <Suspense fallback={<pre {...props}>{children}</pre>}>
                <SuspenseShikiCodeBlock
                  className={codeBlock.className}
                  code={codeBlock.code}
                  themeName={diffThemeName}
                  isStreaming={isStreaming}
                />
              </Suspense>
            </CodeHighlightErrorBoundary>
          </MarkdownCodeBlock>
        );
      },
    }),
    [
      cwd,
      decorateLink,
      diffThemeName,
      environmentId,
      isStreaming,
      parentSuffixByPath,
      renderImage,
      resolvedTheme,
      skills,
    ],
  );

  const incrementalParsing = isStreaming === true && /(?:^|\n) {0,3}(?:`{3}|~{3})/.test(text);

  const mathRenderingEnabled = useAtomValue(
    clientSettingsAtom,
    (settings) => settings.mathRenderingEnabled,
  );
  const hasMath = mathRenderingEnabled && mayContainChatMath(text);
  useEffect(() => {
    if (hasMath) void import("katex/dist/katex.min.css");
  }, [hasMath]);

  const skillNames = useMemo(() => new Set(skills?.map(({ name }) => name)), [skills]);
  const mathSkillSource = hasMath && skillNames.size > 0 && text.includes("$") ? text : undefined;
  const remarkPlugins = useMemo<NonNullable<Options["remarkPlugins"]>>(
    () => [
      remarkGfm,
      remarkGithubAlerts,
      remarkCodexDirectives,
      ...(hasMath
        ? mathSkillSource !== undefined
          ? [[remarkChatMath, { source: mathSkillSource, skillNames }] as const]
          : [remarkChatMath]
        : []),
      // Skill-aware math uses source offsets. The incremental parser can pass a rebased suffix.
      ...(incrementalParsing && mathSkillSource === undefined
        ? [createIncrementalMarkdownPlugin()]
        : []),
    ],
    [hasMath, incrementalParsing, mathSkillSource, skillNames],
  );
  const rehypePlugins = useMemo<NonNullable<Options["rehypePlugins"]>>(
    () => (hasMath ? [rehypeChatMath] : []),
    [hasMath],
  );

  return (
    <div className="chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/80">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={markdownComponents}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export default memo(ChatMarkdown);
