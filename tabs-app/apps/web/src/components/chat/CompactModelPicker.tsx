import type {
  ModelSlug,
  ProviderInstanceId,
  ProviderKind,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  ServerProvider,
} from "@tabs/contracts";
import {
  applyClaudePromptEffortPrefix,
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionCurrentValue,
  isReasoningSelectDescriptor,
} from "@tabs/shared/model";
import { useNavigate } from "@tanstack/react-router";
import type { VariantProps } from "class-variance-authority";
import { BotIcon, CheckIcon, ChevronDownIcon, PlusIcon, SearchIcon } from "lucide-react";
import { memo, useId, useMemo, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { goToSettings } from "~/lib/settingsLayerStore";
import { useSettingsViewState } from "~/state/scopedStateStore";
import { useSettings } from "../../hooks/useSettings";
import { useEnvironmentModelPreferences } from "../../hooks/useEnvironmentModelPreferences";
import { applyCustomModelOrdering } from "../../modelOrdering";
import { ComposerEffortBars, describeEffort } from "./ComposerEffortDisplay";
import { getProviderSnapshot } from "../../providerModels";
import { rankModelPickerSearch } from "@tabs/client-runtime/model-search";
import { modelAccountBlock, modelAccountNotice, visibleAccountModels } from "./modelPickerCatalog";
import { useModelPickerKeyboard } from "./useModelPickerKeyboard";
import type { ProviderPickerKind } from "../../session-logic";
import { Button, type buttonVariants } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  AVAILABLE_PROVIDER_OPTIONS,
  PROVIDER_ICON_BY_PROVIDER,
  providerIconClassName,
} from "./ProviderModelPicker";
import { deriveDescriptorTraits, replaceDescriptorCurrentValue } from "./TraitsPicker";
import { accountTitle, providerAccounts } from "./providerAccounts";
import type { MultipleModelPickerProps } from "./multipleModelDraft";
import "./compact-model-picker.css";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

interface ModelRow {
  readonly provider: ProviderPickerKind;
  readonly slug: string;
  readonly name: string;
}

/**
 * The model picker for tight spaces: one slim panel with a row of provider icons, a search field,
 * the models, and, for the chosen model, its thinking level. It stays open after a model is picked
 * so the thinking level can be set in the same visit. Use the full picker when there is room.
 */
export const CompactModelPicker = memo(function CompactModelPicker(
  props: MultipleModelPickerProps & {
    environmentId?: string | undefined;
    onAddProvider?: () => void;
    browseAccount?: ProviderPickerKind | null;
    provider: ProviderPickerKind;
    model: ModelSlug;
    lockedProvider: ProviderPickerKind | null;
    providers: ReadonlyArray<ServerProvider>;
    modelOptionsByProvider: Partial<
      Record<ProviderPickerKind, ReadonlyArray<{ slug: string; name: string }>>
    >;
    /** The thinking-level choices already made for the chosen model. */
    modelOptions?: ReadonlyArray<ProviderOptionSelection> | null | undefined;
    /** The message being written, for models whose top thinking level is set from the prompt. */
    prompt?: string;
    onPromptChange?: (prompt: string) => void;
    onProviderModelChange: (provider: ProviderPickerKind, model: ModelSlug) => void;
    onModelOptionsChange?: (options: ReadonlyArray<ProviderOptionSelection> | undefined) => void;
    activeProviderIconClassName?: string;
    triggerVariant?: VariantProps<typeof buttonVariants>["variant"];
    triggerClassName?: string;
    disabled?: boolean;
    ariaLabel?: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  },
) {
  const navigate = useNavigate();
  const { providerModelPreferences } = useEnvironmentModelPreferences(props.environmentId);
  const effortDisplay = useSettings((settings) => settings.effortDisplay);
  const [, updateSettingsViewState] = useSettingsViewState();
  const [internalOpen, setInternalOpen] = useState(false);
  const triggerId = useId();
  const [tab, setTab] = useState<ProviderPickerKind | null>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const setOpen = (open: boolean) => {
    if (!open) {
      setTab(null);
      setQuery("");
    }
    (props.onOpenChange ?? setInternalOpen)(open);
  };

  const activeProvider = props.lockedProvider ?? props.provider;
  const shownProvider = props.lockedProvider ?? tab ?? props.browseAccount ?? activeProvider;
  const accounts = useMemo(() => providerAccounts(props.providers), [props.providers]);
  const tabs = useMemo(
    () =>
      Array.from(accounts.values())
        .filter((account) => !props.lockedProvider || props.lockedProvider === account.instanceId)
        .map((account) => ({
          value: account.instanceId as ProviderPickerKind,
          label: accountTitle(
            AVAILABLE_PROVIDER_OPTIONS.find((option) => option.value === account.instanceId)
              ?.label ?? account.label,
            account,
          ),
          driver: account.driver as ProviderPickerKind,
          ordinal: account.total > 1 ? account.ordinal : null,
          accent: account.accent,
        })),
    [accounts, props.lockedProvider],
  );
  const activeTab = tabs.find((option) => option.value === activeProvider);
  const ActiveIcon = PROVIDER_ICON_BY_PROVIDER[activeTab?.driver ?? activeProvider] ?? BotIcon;
  const selectedName =
    props.modelOptionsByProvider[activeProvider]?.find((option) => option.slug === props.model)
      ?.name ?? props.model;

  const rows = useMemo<ReadonlyArray<ModelRow>>(() => {
    const searching = Boolean(query.trim());
    const sources = searching ? tabs.map((option) => option.value) : [shownProvider];
    const candidates = sources.flatMap((provider) => {
      const options = props.modelOptionsByProvider[provider] ?? [];
      const preferences = providerModelPreferences[provider as ProviderInstanceId];
      const snapshot = getProviderSnapshot(props.providers, provider);
      if (!snapshot || modelAccountBlock(snapshot)) return [];
      const account = tabs.find((option) => option.value === provider);
      const info = new Map(snapshot.models.map((model) => [model.slug, model]));
      const visible = visibleAccountModels(
        options.map((option) => info.get(option.slug) ?? option),
        preferences?.hiddenModels,
        provider === activeProvider ? props.model : undefined,
      );
      const ordered = preferences?.modelOrder.length
        ? applyCustomModelOrdering(visible, preferences.modelOrder)
        : visible;
      const favorites = new Set(preferences?.favoriteModels);
      const mapped = ordered.map(({ slug, name }) => {
        const model = info.get(slug);
        return {
          provider,
          slug,
          name,
          driverKind: snapshot.driver,
          providerDisplayName: [account?.label, snapshot.displayName].filter(Boolean).join(" "),
          ...(model?.shortName ? { shortName: model.shortName } : {}),
          ...(model?.subProvider ? { subProvider: model.subProvider } : {}),
          isFavorite: favorites.has(slug),
        };
      });
      return preferences?.favoritesFirst
        ? mapped.toSorted((a, b) => Number(b.isFavorite) - Number(a.isFavorite))
        : mapped;
    });
    return searching ? rankModelPickerSearch(candidates, query, (model) => model) : candidates;
  }, [
    activeProvider,
    props.model,
    props.modelOptionsByProvider,
    props.providers,
    providerModelPreferences,
    query,
    shownProvider,
    tabs,
  ]);

  const instance = getProviderSnapshot(props.providers, activeProvider);
  const traits = deriveDescriptorTraits(
    (instance?.driver ?? activeProvider) as ProviderKind,
    instance?.models ?? [],
    props.model,
    props.prompt ?? "",
    props.modelOptions,
    props.onPromptChange !== undefined,
  );

  const effort = describeEffort(
    traits.descriptors.find(isReasoningSelectDescriptor),
    effortDisplay,
    traits.ultrathinkPromptControlled ? "ultrathink" : undefined,
  );

  const choose = (row: ModelRow, extend = false) => {
    if (modelAccountBlock(getProviderSnapshot(props.providers, row.provider))) return;
    if (extend && props.onToggleModel) {
      props.onToggleModel(row.provider, row.slug as ModelSlug);
      return;
    }
    props.onProviderModelChange(row.provider, row.slug as ModelSlug);
    setTab(row.provider);
    setQuery("");
    // Nothing more to set for a model without thinking levels, so the choice closes the panel.
    const next = getProviderSnapshot(props.providers, row.provider);
    const more = deriveDescriptorTraits(
      (next?.driver ?? row.provider) as ProviderKind,
      next?.models ?? [],
      row.slug,
      props.prompt ?? "",
      undefined,
      false,
    ).hasAnyControls;
    if (!more || !props.onModelOptionsChange) setOpen(false);
  };

  const showAccount = (id: ProviderPickerKind) => {
    setTab(id);
    setQuery("");
  };
  const onPickerKeyDown = useModelPickerKeyboard({
    rail: "horizontal",
    account: shownProvider,
    accounts: tabs
      .filter(({ value }) => !modelAccountBlock(getProviderSnapshot(props.providers, value)))
      .map(({ value }) => value),
    showAccount,
    query,
    openSearch: (initial) => {
      setQuery(initial);
      searchRef.current?.focus();
    },
    close: () => setOpen(false),
    choose: (index, extend) => {
      const row = rows[index];
      if (row) choose(row, extend);
    },
  });
  const notice = modelAccountNotice(getProviderSnapshot(props.providers, shownProvider));

  const openSignIn = (provider: ProviderPickerKind) => {
    setOpen(false);
    updateSettingsViewState((current) => ({
      activeSection: "providers",
      openProviderDetails: { ...current.openProviderDetails, [provider]: true },
    }));
    goToSettings(navigate);
  };

  const setLevel = (descriptor: SelectDescriptor, value: string) => {
    if (descriptor.promptInjectedValues?.includes(value)) {
      props.onPromptChange?.(applyClaudePromptEffortPrefix(props.prompt ?? "", "ultrathink"));
      return;
    }
    if (traits.ultrathinkPromptControlled && descriptor.id === traits.primarySelectDescriptor?.id) {
      props.onPromptChange?.((props.prompt ?? "").replace(/^Ultrathink:\s*/i, ""));
    }
    props.onModelOptionsChange?.(
      buildProviderOptionSelectionsFromDescriptors(
        replaceDescriptorCurrentValue(traits.descriptors, descriptor.id, value),
      ),
    );
  };
  const setFlag = (descriptor: BooleanDescriptor, value: boolean) =>
    props.onModelOptionsChange?.(
      buildProviderOptionSelectionsFromDescriptors(
        replaceDescriptorCurrentValue(traits.descriptors, descriptor.id, value),
      ),
    );

  return (
    <Popover
      open={props.open ?? internalOpen}
      triggerId={triggerId}
      onOpenChange={(next) => {
        if (props.disabled) return;
        setOpen(next);
      }}
    >
      <PopoverTrigger
        id={triggerId}
        render={
          <Button
            size="sm"
            variant={props.triggerVariant ?? "ghost"}
            aria-label={`${props.ariaLabel ?? "Model"}: ${selectedName}`}
            aria-description={
              [activeTab?.ordinal && activeTab.label, effort?.label].filter(Boolean).join(" · ") ||
              undefined
            }
            title={activeTab?.label}
            data-model-picker-trigger="true"
            disabled={props.disabled}
            className={cn(
              "min-w-0 max-w-44 shrink justify-start overflow-hidden whitespace-nowrap px-2 text-muted-foreground/80 hover:text-foreground [&_svg]:mx-0",
              props.triggerClassName,
            )}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ActiveIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0",
              providerIconClassName(
                activeTab?.driver ?? activeProvider,
                "text-muted-foreground/80",
              ),
              props.activeProviderIconClassName,
            )}
          />
          {activeTab?.ordinal && (
            <span aria-hidden="true" className="text-2xs tabular-nums">
              {activeTab.ordinal}
            </span>
          )}
          <span className="min-w-0 truncate">
            {selectedName}
            {effort && !effort.bars ? ` · ${effort.label}` : ""}
          </span>
          {effort?.bars && <ComposerEffortBars {...effort.bars} label={effort.label} />}
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
        </span>
      </PopoverTrigger>
      <PopoverPopup
        aria-label="Choose model"
        align="start"
        side="top"
        sideOffset={8}
        initialFocus={searchRef}
        className="cmp-popup"
        viewportClassName="!p-0"
      >
        <div onKeyDownCapture={onPickerKeyDown} className="cmp" data-testid="compact-model-picker">
          {tabs.length > 1 || (props.onAddProvider && !props.lockedProvider) ? (
            <div className="flex min-w-0 items-center gap-1">
              <div className="cmp-rail min-w-0 flex-1" role="tablist" aria-label="Provider">
                {tabs.map((option) => {
                  const Icon = PROVIDER_ICON_BY_PROVIDER[option.driver] ?? BotIcon;
                  const reason = modelAccountBlock(
                    getProviderSnapshot(props.providers, option.value),
                  );
                  const selected = !query && option.value === shownProvider;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="tab"
                      data-picker-account={option.value}
                      disabled={reason !== null && reason !== "Sign in"}
                      aria-selected={selected}
                      aria-label={reason ? `${option.label}, ${reason}` : option.label}
                      title={reason ? `${option.label}: ${reason}` : option.label}
                      data-unavailable={reason !== null}
                      className="cmp-tab no-drag relative"
                      onClick={() => {
                        if (reason === "Sign in") openSignIn(option.value);
                        else if (!reason) showAccount(option.value);
                      }}
                    >
                      <Icon
                        aria-hidden="true"
                        className={cn("size-4", providerIconClassName(option.driver, ""))}
                      />
                      {option.accent && (
                        <span
                          aria-hidden
                          data-account-accent
                          className="absolute top-1 left-1 size-1.5 rounded-full"
                          style={{ backgroundColor: option.accent }}
                        />
                      )}
                      {option.ordinal && (
                        <span aria-hidden="true" className="text-2xs tabular-nums">
                          {option.ordinal}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {props.onAddProvider && !props.lockedProvider ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  data-picker-account=""
                  className="no-drag shrink-0 text-muted-foreground"
                  aria-label="Add provider"
                  title="Add provider"
                  onClick={() => {
                    setOpen(false);
                    props.onAddProvider?.();
                  }}
                >
                  <PlusIcon aria-hidden className="size-4" />
                </Button>
              ) : null}
            </div>
          ) : null}
          <label className="cmp-search">
            <SearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <input
              ref={searchRef}
              data-picker-search
              aria-controls={triggerId + "-results"}
              type="text"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
              }}
            />
          </label>
          {props.onToggleModel && (
            <p className="px-3 py-1 text-[11px] text-muted-foreground">
              Shift-click or Shift+Enter to run in separate worktrees
            </p>
          )}
          {!query && notice && (
            <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
              {notice}
            </p>
          )}
          <ul
            id={triggerId + "-results"}
            className="cmp-list"
            role="listbox"
            aria-label="Models"
            aria-multiselectable={Boolean(props.onToggleModel)}
          >
            {rows.length === 0 ? (
              <li className="cmp-empty">
                {query ? `No model matches “${query.trim()}”` : "No models available"}
              </li>
            ) : (
              rows.map((row, index) => {
                const selected =
                  props.multipleModels?.some(
                    (selection) =>
                      selection.instanceId === row.provider && selection.model === row.slug,
                  ) ??
                  (row.provider === activeProvider && row.slug === props.model);
                const account = tabs.find((option) => option.value === row.provider);
                const RowIcon =
                  PROVIDER_ICON_BY_PROVIDER[account?.driver ?? row.provider] ?? BotIcon;
                return (
                  <li key={`${row.provider}:${row.slug}`} role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-picker-result
                      data-active={index === 0 && Boolean(query)}
                      className="cmp-row no-drag"
                      onClick={(event) => choose(row, event.shiftKey)}
                      onKeyDown={(event) => {
                        if (event.shiftKey && event.key === "Enter" && props.onToggleModel) {
                          event.preventDefault();
                          choose(row, true);
                        }
                      }}
                    >
                      {query ? (
                        <RowIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate">{row.name}</span>
                      {query && account && (
                        <span
                          dir="auto"
                          title={account.label}
                          className="max-w-24 truncate text-xs text-muted-foreground"
                        >
                          {account.label}
                        </span>
                      )}
                      {selected ? <CheckIcon aria-hidden="true" className="size-3.5" /> : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {props.onModelOptionsChange && traits.hasAnyControls ? (
            <div className="cmp-think">
              {traits.selectDescriptors.map((descriptor) => {
                const current =
                  traits.ultrathinkPromptControlled &&
                  descriptor.id === traits.primarySelectDescriptor?.id
                    ? "ultrathink"
                    : getProviderOptionCurrentValue(descriptor);
                return (
                  <div key={descriptor.id} className="cmp-think-row">
                    <span className="cmp-think-label">{descriptor.label}</span>
                    <div role="radiogroup" aria-label={descriptor.label} className="cmp-seg">
                      {descriptor.options.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={current === option.id}
                          className="cmp-seg-item no-drag"
                          onClick={() => setLevel(descriptor, option.id)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
              {traits.booleanDescriptors.map((descriptor) => (
                <div key={descriptor.id} className="cmp-think-row">
                  <span className="cmp-think-label">{descriptor.label}</span>
                  <div role="radiogroup" aria-label={descriptor.label} className="cmp-seg">
                    {[
                      { label: "Off", value: false },
                      { label: "On", value: true },
                    ].map((choice) => (
                      <button
                        key={choice.label}
                        type="button"
                        role="radio"
                        aria-checked={(descriptor.currentValue === true) === choice.value}
                        className="cmp-seg-item no-drag"
                        onClick={() => setFlag(descriptor, choice.value)}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
