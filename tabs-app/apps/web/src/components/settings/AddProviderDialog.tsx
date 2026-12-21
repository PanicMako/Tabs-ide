import { ACP_REGISTRY_MAX_AGENTS, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH } from "@tabs/contracts";
import type {
  AcpRegistrySearchAgent,
  ManagedPolicySummary,
  ProviderInstanceConfig,
} from "@tabs/contracts";
import { managedProviderFields } from "./providerSettings.shared";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  InfoIcon,
  LoaderCircleIcon,
  SearchIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";

import { randomUUID } from "~/lib/utils";
import { SegmentedControl } from "../ui/segmented-control";
import { RegistryAgentIcon } from "./RegistryAgentIcon";
import { ProviderAccentPicker } from "./ProviderAccentPicker";
import { withProviderAccent } from "./providerAccent";
import type { ProviderRegistryServer } from "./providerSetupConnection";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { MuseIcon, PiIcon } from "../Icons";
import {
  accountFolderFieldFor,
  accountFolderError,
  availableInstanceId,
  buildBuiltInInstance,
  buildLocalAcpInstance,
  buildRegistryInstance,
  configuredRegistryAgentIds,
  sharesLoginAcrossInstances,
  suggestAccountLabel,
  validateInstanceId,
} from "./addProvider.logic";
import { DRIVER_OPTIONS } from "./providerDriverMeta";
import { Details, Summary } from "../ui/disclosure";

type IconComponent = ComponentType<{ className?: string }>;

interface BuiltInChoice {
  readonly driver: string;
  readonly label: string;
  readonly icon: IconComponent;
  readonly badge?: string | undefined;
}

const BUILT_IN_CHOICES: ReadonlyArray<BuiltInChoice> = [
  ...DRIVER_OPTIONS.map((option) => ({
    driver: option.value as string,
    label: option.label,
    icon: option.icon,
    badge: option.badgeLabel,
  })),
  { driver: "muse", label: "Muse Code", icon: MuseIcon },
  { driver: "pi", label: "Pi", icon: PiIcon },
];

type Choice =
  | { readonly kind: "builtIn"; readonly choice: BuiltInChoice }
  | { readonly kind: "registry"; readonly agent: AcpRegistrySearchAgent }
  | { readonly kind: "local" };

const SEARCH_DEBOUNCE_MS = 300;

const REGISTRY_PAGE_SIZE = 32;

const RegistryEntries = memo(function RegistryEntries({
  agents,
  added,
  preparingId,
  onPrepare,
}: {
  agents: ReadonlyArray<AcpRegistrySearchAgent>;
  added: ReadonlySet<string>;
  preparingId: string | null;
  onPrepare: (agent: AcpRegistrySearchAgent) => Promise<void>;
}) {
  const [count, setCount] = useState(REGISTRY_PAGE_SIZE);
  const focusAgent = useRef<string | undefined>(undefined);
  const next = Math.min(agents.length - count, REGISTRY_PAGE_SIZE);
  return (
    <ul
      aria-label="Compatible agents"
      className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/70"
    >
      {agents.slice(0, count).map((agent) => {
        const isAdded = added.has(agent.id);
        const preparing = preparingId === agent.id;
        const action = isAdded ? "Add another" : "Add";
        return (
          <li key={agent.id} className="flex items-center gap-3 px-3 py-2.5">
            <RegistryAgentIcon url={agent.icon} />
            <div className="min-w-0 flex-1">
              <div dir="auto" className="truncate text-sm font-medium">
                {agent.name}
              </div>
              {agent.description && (
                <div dir="auto" className="truncate text-xs text-muted-foreground">
                  {agent.description}
                </div>
              )}
            </div>
            <Button
              size="xs"
              variant="outline"
              aria-label={`${preparing ? "Preparing" : action} ${agent.name}`}
              ref={(button) => {
                if (button && focusAgent.current === agent.id) {
                  focusAgent.current = undefined;
                  button.focus();
                }
              }}
              disabled={preparingId !== null}
              onClick={() => void onPrepare(agent)}
            >
              {preparing ? (
                <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
              ) : (
                action
              )}
            </Button>
          </li>
        );
      })}
      {next > 0 && (
        <li className="p-1">
          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            disabled={preparingId !== null}
            onClick={() => {
              focusAgent.current = agents[count]?.id;
              setCount(count + next);
            }}
          >
            Show {next} more
          </Button>
        </li>
      )}
    </ul>
  );
});

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

/**
 * One place to add anything an agent can run on: another account of Codex or Claude,
 * any other built-in provider, an agent from the ACP registry, or your own command.
 */
export function AddProviderDialog(props: {
  readonly open: boolean;
  readonly environmentLabel?: string | undefined;
  readonly canConnectChatGpt?: boolean;
  readonly getRegistry: () => ProviderRegistryServer;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly takenIds: ReadonlySet<string>;
  /** Display names of configured instances per driver, for numbering new accounts. */
  readonly labelsByDriver: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly hasSignedInAccount: (driver: string) => boolean;
  readonly onCreate: (instanceId: string, instance: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [query, setQuery] = useState("");
  const [agents, setAgents] = useState<ReadonlyArray<AcpRegistrySearchAgent>>([]);
  const [completedQuery, setCompletedQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [binaryPath, setBinaryPath] = useState("");
  const [codexMode, setCodexMode] = useState<"existing" | "managed">("existing");
  // A registration can survive removal from Settings. Never derive its ID from a reused name.
  const [newCodexId] = useState(() => `codex_${randomUUID()}`);
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allowedDrivers = props.managedPolicy?.limits?.providers?.allowedDrivers;
  const acpAllowed = allowedDrivers?.some((driver) => driver === "acpRegistry") ?? true;
  const added = useMemo(() => configuredRegistryAgentIds(props.instances), [props.instances]);

  const [accent, setAccent] = useState<string | null>(null);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [idOverride, setIdOverride] = useState<string | null>(null);
  const [folderOverride, setFolderOverride] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        name: string;
        accent: string | null;
        binaryPath: string;
        folder: string | null;
        id: string | null;
      }
    >
  >({});
  const requestId = useRef(0);
  const busy = saving || preparingId !== null;
  const getRegistry = props.getRegistry;
  const back = () => {
    if (busy) return;
    if (choice?.kind === "builtIn") {
      setDrafts((previous) => ({
        ...previous,
        [choice.choice.driver]: {
          name,
          accent,
          binaryPath,
          folder: folderOverride,
          id: idOverride,
        },
      }));
    }
    setChoice(null);
    setName("");
    setAccent(null);
    setIdOverride(null);
    setFolderOverride(null);
    setBinaryPath("");
    setError(null);
  };
  useEffect(
    () => () => {
      requestId.current++;
    },
    [],
  );

  const searchInput = useRef<HTMLInputElement>(null);
  const [submission, setSubmission] = useState<{ query: string } | null>(null);
  const searchTerm = query.trim();
  const submitSearch = () => setSubmission({ query: searchTerm });

  // Opening account setup alone must not contact a third-party registry.
  useEffect(() => {
    if (!props.open || choice !== null || !acpAllowed || !registryOpen) return;
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    const timer = window.setTimeout(
      () => {
        Promise.resolve()
          .then(() =>
            cancelled
              ? { agents: [] }
              : getRegistry().searchAcpRegistry({
                  query: searchTerm,
                  limit: ACP_REGISTRY_MAX_AGENTS,
                }),
          )
          .then((result) => {
            if (cancelled) return;
            setAgents(result.agents);
            setCompletedQuery(searchTerm);
          })
          .catch((cause) => {
            if (cancelled) return;
            setAgents([]);
            setSearchError(errorText(cause, "Could not reach the ACP registry."));
          })
          .finally(() => {
            if (!cancelled) setSearching(false);
          });
      },
      !searchTerm || submission?.query === searchTerm ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [props.open, choice, searchTerm, submission, acpAllowed, registryOpen, getRegistry]);

  const needle = query.trim().toLowerCase();
  const builtIns = BUILT_IN_CHOICES.filter(
    (entry) =>
      (allowedDrivers?.some((driver) => driver === entry.driver) ?? true) &&
      (entry.label.toLowerCase().includes(needle) ||
        (entry.driver === "codex" && props.canConnectChatGpt && "chatgpt".includes(needle))),
  );
  const showLocal =
    acpAllowed &&
    (needle === "" || "local command acp custom".split(" ").some((word) => word.includes(needle)));

  const startBuiltIn = (entry: BuiltInChoice) => {
    const existing = props.labelsByDriver[entry.driver] ?? [];
    const label = existing.length === 0 ? entry.label : suggestAccountLabel(entry.label, existing);
    const draft = drafts[entry.driver];
    setName(draft?.name ?? label);
    setAccent(draft?.accent ?? null);
    setIdOverride(draft?.id ?? null);
    setBinaryPath(draft?.binaryPath ?? "");
    setFolderOverride(draft?.folder ?? null);
    setChoice({ kind: "builtIn", choice: entry });
    setError(null);
  };

  const startRegistry = useCallback(
    async (agent: AcpRegistrySearchAgent) => {
      const request = ++requestId.current;
      setPreparingId(agent.id);
      setError(null);
      try {
        const prepared = await getRegistry().prepareAcpRegistryAgent({
          agentId: agent.id,
        });
        if (requestId.current !== request) return;
        setName(agent.name);
        setChoice({
          kind: "registry",
          agent: { ...agent, version: prepared.version, distribution: prepared.distribution },
        });
      } catch (cause) {
        if (requestId.current !== request) return;
        setError(errorText(cause, `Could not prepare ${agent.name}.`));
      } finally {
        if (requestId.current === request) setPreparingId(null);
      }
    },
    [getRegistry],
  );

  const driver = choice?.kind === "builtIn" ? choice.choice.driver : "acpRegistry";
  const fields = managedProviderFields(props.managedPolicy, driver);
  const canChooseCodexMode =
    driver === "codex" && props.canConnectChatGpt === true && !fields.includes("config.setupMode");
  const managedCodex = canChooseCodexMode && codexMode === "managed";
  const instanceId = managedCodex
    ? newCodexId
    : (idOverride ?? availableInstanceId(driver, name, props.takenIds));
  const binaryManaged = fields.includes("config.binaryPath");
  const folderField =
    choice?.kind === "builtIn" && !managedCodex ? accountFolderFieldFor(driver) : undefined;
  const folderManaged =
    folderField !== undefined && fields.includes(`config.${folderField.configKey}`);
  const accountFolder = folderOverride ?? folderField?.suggest(instanceId) ?? "";
  const folderError =
    folderField && !folderManaged
      ? accountFolderError(folderField, accountFolder, props.instances)
      : null;
  const nameError = name.trim().length === 0 ? "Give this account a name." : null;
  const idError = nameError ?? validateInstanceId(instanceId, props.takenIds);
  const localInvalid = choice?.kind === "local" && command.trim().length === 0;

  const create = async () => {
    if (!choice || busy || idError || localInvalid || folderError) return;
    const instance =
      choice.kind === "builtIn"
        ? buildBuiltInInstance({
            driver,
            label: name,
            accountFolder: folderManaged ? "" : accountFolder,
            binaryPath: binaryManaged ? "" : binaryPath,
            managedCodex,
          })
        : choice.kind === "registry"
          ? buildRegistryInstance({
              agentId: choice.agent.id,
              label: name,
              iconUrl: choice.agent.icon,
            })
          : buildLocalAcpInstance({ label: name, command, args });
    setSaving(true);
    setError(null);
    try {
      await props.onCreate(instanceId, withProviderAccent(instance, accent));
    } catch (cause) {
      setError(errorText(cause, "Could not add the account. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const identityKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key !== "Enter" ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return;
    event.preventDefault();
    void create();
  };
  const hasAccount = choice?.kind === "builtIn" && props.hasSignedInAccount(driver);

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (saving) return;
        if (!open) requestId.current++;
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {choice === null
              ? "Add a provider"
              : choice.kind === "builtIn"
                ? `Add ${choice.choice.label}`
                : choice.kind === "registry"
                  ? `Add ${choice.agent.name}`
                  : "Add a local agent"}
          </DialogTitle>
          <DialogDescription>
            {props.environmentLabel && (
              <>
                <bdi className="font-medium text-foreground">{props.environmentLabel}</bdi>
                {" · "}
              </>
            )}
            {choice === null
              ? allowedDrivers === undefined
                ? "Choose a provider or add another account."
                : `${props.managedPolicy?.organization} limits which providers you can add.`
              : "Choose how this account appears in the model picker."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          {choice === null ? (
            <>
              <label className="flex items-center gap-2 rounded-md border border-border/70 px-3 py-2 text-sm">
                <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  autoFocus
                  ref={searchInput}
                  disabled={busy}
                  maxLength={ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH}
                  aria-label="Find a provider or agent"
                  placeholder="Search providers and agents…"
                  className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
                  value={query}
                  onChange={(event) => {
                    setSubmission(null);
                    setError(null);
                    setQuery(event.target.value.slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH));
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.defaultPrevented ||
                      event.shiftKey ||
                      event.ctrlKey ||
                      event.altKey ||
                      event.metaKey
                    )
                      return;
                    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                    if (
                      event.key === "Enter" &&
                      registryOpen &&
                      acpAllowed &&
                      !composing &&
                      !event.repeat
                    ) {
                      event.preventDefault();
                      submitSearch();
                      return;
                    }
                    if (event.key !== "Escape" || (!query && !composing && !event.repeat)) return;
                    event.stopPropagation();
                    if (composing) return;
                    event.preventDefault();
                    setQuery("");
                    setSubmission(null);
                    setError(null);
                  }}
                />
              </label>
              {acpAllowed && registryOpen ? (
                <section aria-label="ACP registry" className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                      ACP registry
                      <span role="status" aria-live="polite">
                        {searching ? (
                          <>
                            <LoaderCircleIcon className="inline size-3 animate-spin" aria-hidden />
                            <span className="sr-only">Searching for agents</span>
                          </>
                        ) : searchError ? null : (
                          <span className="tabular-nums">
                            {agents.length}
                            <span className="sr-only">
                              {" "}
                              compatible {agents.length === 1 ? "agent" : "agents"}
                            </span>
                          </span>
                        )}
                      </span>
                    </h3>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setRegistryOpen(false);
                        setAgents([]);
                        setError(null);
                        searchInput.current?.focus();
                      }}
                    >
                      Close registry
                    </Button>
                  </div>
                  {error ? (
                    <Alert variant="error">
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  ) : null}
                  {searchError ? (
                    <div className="flex items-center gap-2">
                      <p role="status" className="flex-1 text-xs text-muted-foreground">
                        {searchError} Built-in providers and local commands still work.
                      </p>
                      <Button variant="outline" size="xs" onClick={submitSearch}>
                        Try again
                      </Button>
                    </div>
                  ) : agents.length === 0 ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      {searching
                        ? "Searching the registry…"
                        : searchTerm
                          ? `No registry agents match “${searchTerm}”.`
                          : "No compatible registry agents found."}
                    </p>
                  ) : (
                    <fieldset
                      className="min-w-0"
                      disabled={searching || completedQuery !== searchTerm}
                    >
                      <RegistryEntries
                        key={completedQuery}
                        agents={agents}
                        added={added}
                        preparingId={preparingId}
                        onPrepare={startRegistry}
                      />
                    </fieldset>
                  )}
                </section>
              ) : null}
              {builtIns.length > 0 ? (
                <section className="space-y-2">
                  <h3 className="text-xs font-medium text-muted-foreground">Providers</h3>
                  <div className="grid grid-cols-2 gap-2">
                    {builtIns.map((entry) => {
                      const Icon = entry.icon;
                      const count = props.labelsByDriver[entry.driver]?.length ?? 0;
                      return (
                        <button
                          key={entry.driver}
                          type="button"
                          disabled={busy}
                          onClick={() => startBuiltIn(entry)}
                          className="flex items-center gap-2.5 rounded-md border border-border/70 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent/60"
                        >
                          <Icon className="provider-brand-icon size-4 shrink-0" />
                          <span className="flex-1 truncate font-medium">{entry.label}</span>
                          {count > 0 ? (
                            <span className="text-[11px] text-muted-foreground">
                              {count} {count === 1 ? "account" : "accounts"}
                            </span>
                          ) : entry.badge ? (
                            <span className="rounded-full border border-border/70 px-1.5 text-[10px] text-muted-foreground">
                              {entry.badge}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}
              {acpAllowed && !registryOpen ? (
                <Button
                  variant="outline"
                  className="w-full justify-between"
                  onClick={() => {
                    setRegistryOpen(true);
                    submitSearch();
                    searchInput.current?.focus();
                  }}
                >
                  Browse ACP registry <ChevronRightIcon aria-hidden className="size-4" />
                </Button>
              ) : null}
              {showLocal ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setName("");
                      setChoice({ kind: "local" });
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md border border-border/70 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent/60"
                  >
                    <TerminalSquareIcon className="size-4 shrink-0" />
                    <span className="flex-1">
                      <span className="font-medium">Use your own command</span>
                      <span className="block text-xs text-muted-foreground">
                        Any agent already installed that speaks the Agent Client Protocol.
                      </span>
                    </span>
                    <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
                  </button>
                </>
              ) : null}
            </>
          ) : (
            <div className="space-y-4 text-sm">
              <div className="space-y-1.5">
                <Label htmlFor="provider-name">Name</Label>
                <Input
                  id="provider-name"
                  onKeyDown={identityKeyDown}
                  dir="auto"
                  aria-describedby="provider-name-help"
                  aria-invalid={Boolean(nameError)}
                  autoFocus
                  value={name}
                  placeholder={choice.kind === "local" ? "My agent" : undefined}
                  onChange={(event) => setName(event.target.value)}
                />
                <p
                  id="provider-name-help"
                  role={nameError ? "alert" : undefined}
                  className={nameError ? "text-xs text-destructive-foreground" : "sr-only"}
                >
                  {nameError ?? "Shown in the model picker."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm font-medium">Account colour</span>
                <ProviderAccentPicker
                  name={name.trim() || "this account"}
                  value={accent ?? undefined}
                  onChange={setAccent}
                />
              </div>
              {canChooseCodexMode && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">Connection</span>
                    <SegmentedControl
                      aria-label="Codex connection"
                      size="sm"
                      value={codexMode}
                      onValueChange={setCodexMode}
                      options={[
                        { value: "existing", label: "Existing CLI", disabled: busy },
                        { value: "managed", label: "ChatGPT", disabled: busy },
                      ]}
                    />
                  </div>
                  {managedCodex && (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Connect with ChatGPT in your browser. Tabs keeps this sign-in separate from
                      the CLI. You can review the runtime before installing anything.
                    </p>
                  )}
                </div>
              )}
              {hasAccount && folderField ? (
                <Alert variant="info" role="note">
                  <InfoIcon aria-hidden />
                  <AlertDescription>
                    {driver === "codex"
                      ? "Use a separate login folder for each Codex account. Accounts that share a Codex home can continue the same session."
                      : "Use a separate configuration folder to keep this Claude login and its settings independent."}
                  </AlertDescription>
                </Alert>
              ) : null}
              {folderField ? (
                <div className="space-y-1.5">
                  <Label htmlFor="provider-folder">{folderField.label}</Label>
                  <Input
                    id="provider-folder"
                    value={folderManaged ? "" : accountFolder}
                    placeholder={
                      folderManaged ? `Managed by ${props.managedPolicy?.organization}` : undefined
                    }
                    disabled={folderManaged}
                    aria-describedby="provider-folder-help"
                    aria-invalid={Boolean(folderError)}
                    onChange={(event) => setFolderOverride(event.target.value)}
                  />
                  <p
                    id="provider-folder-help"
                    role={folderError ? "alert" : undefined}
                    className={
                      folderError
                        ? "text-xs text-destructive-foreground"
                        : "text-xs text-muted-foreground"
                    }
                  >
                    {folderManaged
                      ? `Managed by ${props.managedPolicy?.organization}.`
                      : (folderError ?? folderField.hint)}
                  </p>
                </div>
              ) : null}
              {choice.kind === "builtIn" && driver === "antigravity" ? (
                <p className="text-xs text-muted-foreground">
                  Each Antigravity account keeps its own Google sign-in. After adding it, use Sign
                  in on its row.
                </p>
              ) : null}
              {choice.kind === "builtIn" && sharesLoginAcrossInstances(driver) ? (
                <p className="text-xs text-muted-foreground">
                  {choice.choice.label} keeps one login per computer, so extra instances share it.
                  Use another instance for a different binary or settings.
                </p>
              ) : null}
              {choice.kind === "builtIn" && !managedCodex ? (
                <Details className="text-xs">
                  <Summary className="cursor-pointer text-muted-foreground">Advanced</Summary>
                  <div className="mt-2 space-y-1.5">
                    <Label htmlFor="provider-instance-id">Instance ID</Label>
                    <Input
                      id="provider-instance-id"
                      onKeyDown={identityKeyDown}
                      aria-describedby={idError && !nameError ? "provider-id-error" : undefined}
                      value={instanceId}
                      spellCheck={false}
                      autoComplete="off"
                      aria-invalid={Boolean(idError && !nameError)}
                      onChange={(event) => setIdOverride(event.target.value)}
                    />
                    <p className="text-muted-foreground">
                      A unique ID on this machine. Use letters, numbers, hyphens or underscores.
                    </p>
                    <Label className="mt-3" htmlFor="provider-binary">
                      Binary path
                    </Label>
                    <Input
                      id="provider-binary"
                      placeholder="Detected automatically"
                      value={binaryManaged ? "" : binaryPath}
                      disabled={binaryManaged}
                      onChange={(event) => setBinaryPath(event.target.value)}
                    />
                    {binaryManaged ? (
                      <p className="text-xs text-muted-foreground">
                        Managed by {props.managedPolicy?.organization}.
                      </p>
                    ) : null}
                  </div>
                </Details>
              ) : null}
              {choice.kind === "registry" ? (
                <p className="text-xs text-muted-foreground">
                  {choice.agent.name} {choice.agent.version} is ready. Tabs checks it after you add
                  it and shows what is needed to sign in.
                </p>
              ) : null}
              {choice.kind === "local" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="local-command">Command</Label>
                    <Input
                      id="local-command"
                      aria-invalid={localInvalid}
                      aria-describedby={localInvalid ? "provider-command-error" : undefined}
                      placeholder="my-agent"
                      value={command}
                      onChange={(event) => setCommand(event.target.value)}
                    />
                    {localInvalid && (
                      <p
                        role="alert"
                        id="provider-command-error"
                        className="text-xs text-muted-foreground"
                      >
                        Enter the executable to run on this machine.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="local-args">Arguments</Label>
                    <Input
                      id="local-args"
                      placeholder="acp"
                      value={args}
                      onChange={(event) => setArgs(event.target.value)}
                    />
                  </div>
                </>
              ) : null}
            </div>
          )}
          {choice && (error || (!nameError && idError)) ? (
            <p role="alert" id="provider-id-error" className="text-xs text-destructive-foreground">
              {error ?? idError}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {choice !== null ? (
            <Button variant="ghost" className="mr-auto" disabled={busy} onClick={back}>
              <ArrowLeftIcon className="mr-1.5 size-3.5" />
              Back
            </Button>
          ) : null}
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              requestId.current++;
              props.onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          {choice !== null ? (
            <Button
              disabled={busy || idError !== null || localInvalid || Boolean(folderError)}
              onClick={() => void create()}
            >
              {saving ? (
                <LoaderCircleIcon aria-hidden className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <CheckIcon aria-hidden className="mr-1.5 size-3.5" />
              )}
              {saving ? "Adding…" : managedCodex ? "Add and connect" : "Add"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
