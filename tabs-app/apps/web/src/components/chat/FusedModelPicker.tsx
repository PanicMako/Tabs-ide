import "./composer-menu.css";
import type { MultipleModelPickerProps } from "./multipleModelDraft";
import { accountTitle, providerAccounts } from "./providerAccounts";
import { providerRailUsage } from "./providerRailUsage";
import {
  ProviderUsageDetails,
  ProviderUsageRing,
  useProviderUsageClock,
} from "./ProviderUsageRing";
import {
  type ModelSlug,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ServerProvider,
} from "@tabs/contracts";
import { formatProviderUpdateRequiredNotice } from "@tabs/client-runtime/providerUpdateRequiredModels";
import {
  applyClaudePromptEffortPrefix,
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
  isClaudeUltrathinkPrompt,
  isReasoningSelectDescriptor,
} from "@tabs/shared/model";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { rankModelPickerSearch } from "@tabs/client-runtime/model-search";
import { modelAccountBlock, modelAccountNotice, visibleAccountModels } from "./modelPickerCatalog";
import { useModelPickerKeyboard } from "./useModelPickerKeyboard";
import gsap from "gsap";
import {
  BotIcon,
  ChevronDownIcon,
  LayersIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  XIcon,
  CheckIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ClaudeAI,
  AntigravityIcon,
  CopilotIcon,
  CursorIcon,
  DroidIcon,
  GrokIcon,
  type Icon,
  KiloIcon,
  OpenAI,
  OpenCodeIcon,
  OpenRouterIcon,
} from "../Icons";
import {
  groupNativeThinkingVariants,
  nativeThinkingDescriptor,
  NATIVE_THINKING_OPTION,
  resolveNativeThinkingSelection,
  type ThinkingModel,
} from "./nativeThinkingVariants";
import nyanCatSliderWideGif from "~/assets/nyan-cat-slider-wide.gif";
import { cn } from "~/lib/utils";
import { getProviderModels, getProviderSnapshot } from "../../providerModels";
import { PROVIDER_OPTIONS, type ProviderPickerKind } from "../../session-logic";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  useEnvironmentModelPreferences,
  useUpdateEnvironmentModelPreferences,
} from "../../hooks/useEnvironmentModelPreferences";
import { curateModels, SHORTLIST_LIMIT } from "./fusedModelCuration";
import {
  arrangeFavoritesFirst,
  getFavoriteModels,
  isFavoriteModel,
  isFavoritesFirst,
} from "../../modelFavorites";
import { getPinnedModels, isPinnedModel, togglePinnedModel } from "../../modelPinning";
import { applyCustomModelOrdering } from "../../modelOrdering";
import { collectReasoningChoices, formatThinkingHeaderWords } from "../../reasoningOrdering";
import { ComposerEffortBars, describeEffort } from "./ComposerEffortDisplay";
import { useTheme } from "../../hooks/useTheme";

// ─────────────────────────────────────────────────────────────────────────
// FusedModelPicker — AI Cockpit Matrix design (Aligned Columns & Compact Rows)
// Integrates left-sidebar provider selector, core tracks representing
// reasoning effort levels aligned to global header columns, inline sub-control
// pills (context size, open-code variant, and booleans), and a vertical lever
// on the right side for fastMode (Ultra).
// ─────────────────────────────────────────────────────────────────────────

const PROVIDER_ICON_BY_PROVIDER: Record<ProviderPickerKind, Icon> = {
  codex: OpenAI,
  claudeAgent: ClaudeAI,
  cursor: CursorIcon,
  copilot: CopilotIcon,
  grok: GrokIcon,
  opencode: OpenCodeIcon,
  kilo: KiloIcon,
  droid: DroidIcon,
  antigravity: AntigravityIcon,
  openrouter: OpenRouterIcon,
};

const AVAILABLE_PROVIDER_OPTIONS = PROVIDER_OPTIONS.filter(
  (option): option is typeof option & { available: true } => option.available,
);

const BUILT_IN_PROVIDER_IDS: ReadonlySet<string> = new Set(
  AVAILABLE_PROVIDER_OPTIONS.map((option) => option.value),
);

const THEME_COLORS = [
  { hex: "#fbbf24", rgb: "251, 191, 38" },
  { hex: "#34d399", rgb: "52, 211, 153" },
  { hex: "#e879f9", rgb: "232, 121, 249" },
  { hex: "#60a5fa", rgb: "96, 165, 250" },
  { hex: "#f97316", rgb: "249, 115, 22" },
];

const EMPTY_CAPABILITIES = {
  reasoningEffortLevels: [],
  supportsFastMode: false,
  supportsThinkingToggle: false,
  promptInjectedEffortLevels: [],
};

const MODEL_COLUMN_WIDTH_PX = 210;
const TRACK_PADDING_PX = 20;

interface FusedModelPickerProps extends MultipleModelPickerProps {
  environmentId?: string | undefined;
  onAddProvider?: () => void;
  browseAccount?: ProviderPickerKind | null;
  provider: ProviderPickerKind;
  model: ModelSlug;
  lockedProvider: ProviderPickerKind | null;
  providers: ReadonlyArray<ServerProvider>;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  modelOptions?: ReadonlyArray<ProviderOptionSelection> | null | undefined;
  onProviderModelChange: (
    provider: ProviderPickerKind,
    model: ModelSlug,
    options?: ReadonlyArray<ProviderOptionSelection>,
  ) => void;
  onModelOptionsChange: (options: ReadonlyArray<ProviderOptionSelection> | undefined) => void;
  /** Optional ref to anchor the popup to a specific element (e.g. the composer card) instead of the trigger */
  popupAnchorRef?: React.RefObject<HTMLElement | null>;
  triggerClassName?: string;
  ariaLabel?: string | undefined;
  disabled?: boolean | undefined;
  labelOverride?: string | undefined;
  availableProviders?: ReadonlyArray<ProviderPickerKind> | undefined;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  alignOffset?: number;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function getCleanModelName(name: string, activeTab: ProviderPickerKind | "pinned" | null): string {
  if (activeTab === "pinned" || activeTab === null) {
    return name;
  }
  const prefixes: Record<string, ReadonlyArray<string>> = {
    claudeAgent: ["Claude "],
    opencode: ["OpenCode ", "opencode/"],
    codex: ["Codex "],
    cursor: ["Cursor "],
    grok: ["Grok "],
  };
  const list = prefixes[activeTab];
  if (!list) return name;
  for (const prefix of list) {
    if (name.startsWith(prefix)) {
      return name.slice(prefix.length);
    }
  }
  return name;
}

export const FusedModelPicker = memo(function FusedModelPicker(props: FusedModelPickerProps) {
  const { activeThemeId } = useTheme();
  const modelColors =
    activeThemeId === "tabs-monotone-light"
      ? [{ hex: "#3b3b3b", rgb: "59, 59, 59" }]
      : activeThemeId === "tabs-monotone"
        ? [{ hex: "#e5e5e5", rgb: "229, 229, 229" }]
        : THEME_COLORS;
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = props.open ?? internalOpen;
  const usageNow = useProviderUsageClock(isOpen, props.providers);
  const onOpenChange = props.onOpenChange ?? setInternalOpen;
  const triggerId = useId();
  const [selectedTab, setSelectedTab] = useState<ProviderPickerKind | "pinned" | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const searching = Boolean(searchQuery.trim());
  const setIsOpen = useCallback(
    (open: boolean) => {
      onOpenChange(open);
      if (!open) {
        setSelectedTab(null);
        setSearchQuery("");
        setIsSearchOpen(false);
        setShowAllModels(false);
      }
    },
    [onOpenChange],
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [groupPinnedByProvider, setGroupPinnedByProvider] = useState<boolean>(() => {
    try {
      return localStorage.getItem("tabs:group-pinned-by-provider") === "true";
    } catch {
      return false;
    }
  });

  const toggleGroupPinnedByProvider = useCallback(() => {
    setGroupPinnedByProvider((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("tabs:group-pinned-by-provider", String(next));
      } catch {}
      return next;
    });
  }, []);

  const settings = useSettings();
  const { providerModelPreferences } = useEnvironmentModelPreferences(props.environmentId);
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(props.environmentId);
  const { updateSettings } = useUpdateSettings();
  const pinnedList = useMemo(() => getPinnedModels(settings), [settings]);

  const isProviderEnabledInSettings = useCallback(
    (provider: ProviderPickerKind) => {
      const snapshot = getProviderSnapshot(props.providers, provider);
      if (snapshot) return snapshot.enabled || snapshot.instanceId === props.provider;
      if (props.providers.length) return false;
      const anyEnabled = AVAILABLE_PROVIDER_OPTIONS.some((o) => {
        const cfg = (settings.providers as any)?.[o.value];
        return cfg ? cfg.enabled !== false : true;
      });
      if (!anyEnabled) {
        return true;
      }
      const cfg = (settings.providers as any)?.[provider];
      if (cfg && typeof cfg.enabled === "boolean") {
        return cfg.enabled;
      }
      return true;
    },
    [settings.providers, props.provider, props.providers],
  );

  const accounts = useMemo(() => providerAccounts(props.providers), [props.providers]);
  const accountIconFor = useCallback(
    (value: string): Icon =>
      PROVIDER_ICON_BY_PROVIDER[value as ProviderPickerKind] ??
      PROVIDER_ICON_BY_PROVIDER[accounts.get(value)?.driver as ProviderPickerKind] ??
      BotIcon,
    [accounts],
  );

  const providerOptions = useMemo(() => {
    if (props.lockedProvider) {
      const value = props.lockedProvider;
      return [
        {
          value,
          label:
            AVAILABLE_PROVIDER_OPTIONS.find((option) => option.value === value)?.label ??
            accounts.get(value)?.label ??
            value,
          available: true as const,
        },
      ];
    }
    const enabled = AVAILABLE_PROVIDER_OPTIONS.filter((o) =>
      props.availableProviders
        ? props.availableProviders.includes(o.value)
        : isProviderEnabledInSettings(o.value),
    );
    if (enabled.length === 0 && !props.availableProviders && props.providers.length === 0) {
      return AVAILABLE_PROVIDER_OPTIONS;
    }
    // Extra accounts of a provider (a second Codex login, say) sit after the
    // built-in providers, each as its own tab with its own models.
    const extras = [...accounts.values()]
      .filter((account) => !BUILT_IN_PROVIDER_IDS.has(account.instanceId))
      .filter(
        (info) =>
          !props.availableProviders ||
          props.availableProviders.includes(info.driver as ProviderPickerKind) ||
          props.availableProviders.includes(info.instanceId as ProviderPickerKind),
      )
      .map((info) => ({
        value: info.instanceId as ProviderPickerKind,
        label: info.label,
        available: true as const,
      }));
    // A disabled or recently removed extra account still identifies the existing selection.
    if (
      !props.availableProviders &&
      !BUILT_IN_PROVIDER_IDS.has(props.provider) &&
      !accounts.has(props.provider)
    ) {
      extras.push({
        value: props.provider,
        label: getProviderSnapshot(props.providers, props.provider)?.displayName || props.provider,
        available: true,
      });
    }
    return [...enabled, ...extras];
  }, [
    props.provider,
    props.lockedProvider,
    props.availableProviders,
    accounts,
    isProviderEnabledInSettings,
    props.providers,
  ]);

  const activeTab = useMemo(() => {
    if (selectedTab === "pinned") return "pinned";
    if (props.lockedProvider) return props.lockedProvider;
    if (selectedTab && providerOptions.some((o) => o.value === selectedTab)) {
      return selectedTab;
    }
    if (props.browseAccount && providerOptions.some((o) => o.value === props.browseAccount)) {
      return props.browseAccount;
    }
    if (providerOptions.some((o) => o.value === props.provider)) {
      return props.provider;
    }
    return providerOptions[0]?.value ?? props.provider;
  }, [selectedTab, props.lockedProvider, props.provider, props.browseAccount, providerOptions]);
  const activeProvider = props.lockedProvider ?? props.provider;

  const collisionPadding = useMemo(() => ({ top: 12, right: 16, bottom: 12, left: 16 }), []);

  const checkIsPinned = useCallback(
    (providerId: string, modelSlug: string) => {
      return isPinnedModel(pinnedList, providerId, modelSlug);
    },
    [pinnedList],
  );

  const handleTogglePinned = useCallback(
    (providerId: string, modelSlug: string) => {
      const nextPinned = togglePinnedModel(settings, providerId, modelSlug);
      updateSettings({ pinnedModels: nextPinned as any });
    },
    [settings, updateSettings],
  );

  const handleToggleProviderFavorite = useCallback(
    (providerId: string, modelSlug: string) => {
      const model = modelSlug.trim();
      if (!model) return;
      void updateModelPreferences((preferences) => ({
        provider: ProviderInstanceId.make(providerId),
        setModelFavorite: {
          model,
          favorite: !getFavoriteModels(preferences, providerId).includes(model),
        },
      }));
    },
    [updateModelPreferences],
  );

  // Keep the owning account on each row, even in a merged or pinned list.
  const allProviderModels = useMemo(() => {
    if (!isOpen) return [];
    return providerOptions.flatMap(({ value, label }) => {
      const snapshot = getProviderSnapshot(props.providers, value);
      if (!snapshot || modelAccountBlock(snapshot)) return [];
      const prefs = providerModelPreferences[value as ProviderInstanceId];
      const visible = visibleAccountModels(
        snapshot.models,
        prefs?.hiddenModels,
        value === props.provider ? props.model : undefined,
      );
      const providerName = accountTitle(label, accounts.get(value));
      return applyCustomModelOrdering(visible, prefs?.modelOrder).map((model) => ({
        ...model,
        providerId: value,
        driverKind: snapshot.driver,
        providerName,
        searchLabel:
          snapshot.displayName && snapshot.displayName !== providerName
            ? providerName + " " + snapshot.displayName
            : providerName,
      }));
    });
  }, [
    accounts,
    isOpen,
    providerOptions,
    props.providers,
    props.provider,
    props.model,
    providerModelPreferences,
  ]);

  const pinnedModels = useMemo(() => {
    const pinned = new Map(
      pinnedList.map(({ provider, model }, index) => [
        JSON.stringify([provider || "codex", model]),
        index,
      ]),
    );
    const position = (row: (typeof allProviderModels)[number]) =>
      pinned.get(JSON.stringify([row.providerId, row.slug]));
    return allProviderModels
      .filter((row) => position(row) !== undefined)
      .toSorted((a, b) => position(a)! - position(b)!);
  }, [allProviderModels, pinnedList]);

  const models = useMemo(() => {
    const visible = searching
      ? allProviderModels
      : activeTab === "pinned"
        ? pinnedModels
        : allProviderModels.filter((row) => row.providerId === activeTab);
    const grouped = groupNativeThinkingVariants(visible, props.model);
    if (!searching) return grouped;
    return rankModelPickerSearch(grouped, searchQuery, (model) => {
      return {
        name: model.name,
        slug: [model.slug, ...(model.thinkingVariants?.map((item) => item.model.slug) ?? [])].join(
          " ",
        ),
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: model.searchLabel,
        isFavorite:
          isFavoriteModel(model, getFavoriteModels(providerModelPreferences, model.providerId)) ||
          checkIsPinned(model.providerId, model.slug),
      };
    });
  }, [
    activeTab,
    allProviderModels,
    pinnedModels,
    props.model,
    searching,
    searchQuery,
    providerModelPreferences,
    checkIsPinned,
  ]);

  const activeCatalogStatus =
    activeTab === "pinned"
      ? undefined
      : getProviderSnapshot(props.providers, activeTab)?.catalogStatus;
  const emptyCatalogMessage =
    activeCatalogStatus === "failed"
      ? "Model catalog refresh failed. Retry from Settings."
      : activeCatalogStatus === "stale"
        ? "The cached model catalog is unavailable. Retry from Settings."
        : activeCatalogStatus === "loading"
          ? "The model catalog is loading."
          : "No models are available for this provider account.";

  const activeSnapshot =
    activeTab === "pinned" ? undefined : getProviderSnapshot(props.providers, activeTab);
  const updateRequiredNotice = activeSnapshot
    ? formatProviderUpdateRequiredNotice(activeSnapshot, searchQuery)
    : null;

  const activeModel = useMemo(() => {
    if (activeTab === "pinned") {
      return (
        pinnedModels.find((m) => m.providerId === props.provider && m.slug === props.model) ??
        pinnedModels[0] ??
        getProviderModels(props.providers, props.provider).find((m) => m.slug === props.model)
      );
    }
    const provModels = getProviderModels(props.providers, activeTab);
    return provModels.find((m) => m.slug === props.model) ?? provModels[0];
  }, [activeTab, pinnedModels, props.providers, props.provider, props.model]);

  const setModelAndOptions = useCallback(
    (
      provider: ProviderPickerKind,
      slug: string,
      nextOptions?: ReadonlyArray<ProviderOptionSelection>,
    ) => {
      const isTargetClaude =
        (getProviderSnapshot(props.providers, provider)?.driver ?? provider) === "claudeAgent";
      const targetEffort = nextOptions?.find(
        (o) => o.id === "effort" || o.id === "reasoningEffort" || (o as any).name === "effort",
      )?.value;
      const isTargetUltrathink = isTargetClaude && targetEffort === "ultrathink";
      if (isTargetUltrathink) {
        props.onPromptChange(applyClaudePromptEffortPrefix(props.prompt, "ultrathink"));
      } else if (isClaudeUltrathinkPrompt(props.prompt)) {
        props.onPromptChange(applyClaudePromptEffortPrefix(props.prompt, null));
      }
      // Detect if fast mode is currently active from the current model options
      const currentFastActive =
        props.modelOptions?.some(
          (o) =>
            ((o.id === "fastMode" || o.id === "fast") && o.value === true) ||
            ((o.id === "serviceTier" || o.id === "service_tier" || o.id === "tier") &&
              o.value === "fast"),
        ) ?? false;
      // Forward the current fast-mode state to the new model, so switching
      // models doesn't silently reset Fast Mode to off.
      let finalOptions = nextOptions;
      if (currentFastActive && nextOptions !== undefined) {
        const hasFastOption = nextOptions.some(
          (o) =>
            o.id === "fastMode" ||
            o.id === "fast" ||
            o.id === "serviceTier" ||
            o.id === "service_tier" ||
            o.id === "tier",
        );
        if (!hasFastOption) {
          const targetModel = getProviderModels(props.providers, provider).find(
            (m) => m.slug === slug,
          );
          if (targetModel) {
            const targetDescs = getProviderOptionDescriptors({
              caps: targetModel.capabilities ?? EMPTY_CAPABILITIES,
              selections: nextOptions,
            });
            const targetFastBoolean = targetDescs.find(
              (d) => d.type === "boolean" && (d.id === "fastMode" || d.id === "fast"),
            );
            const targetFastSelect = targetDescs.find(
              (d) =>
                d.type === "select" &&
                (d.id === "serviceTier" || d.id === "service_tier" || d.id === "tier") &&
                (d as any).options?.some((o: any) => (o.id ?? o.value) === "fast"),
            );
            if (targetFastBoolean) {
              finalOptions = [
                ...nextOptions.filter((o) => o.id !== targetFastBoolean.id),
                { id: targetFastBoolean.id, value: true },
              ];
            } else if (targetFastSelect) {
              finalOptions = [
                ...nextOptions.filter((o) => o.id !== targetFastSelect.id),
                { id: targetFastSelect.id, value: "fast" },
              ];
            }
          }
        }
      }
      props.onProviderModelChange(provider, slug, finalOptions);
    },
    [props],
  );

  const descriptors = useMemo(
    () =>
      activeModel
        ? getProviderOptionDescriptors({
            caps: activeModel.capabilities ?? EMPTY_CAPABILITIES,
            selections: props.modelOptions,
          }).filter((d) => d.id !== "agent")
        : [],
    [activeModel, props.modelOptions],
  );

  const selectDescriptors = descriptors.filter(
    (d): d is Extract<ProviderOptionDescriptor, { type: "select" }> => d.type === "select",
  );
  const booleanDescriptors = descriptors.filter(
    (d): d is Extract<ProviderOptionDescriptor, { type: "boolean" }> => d.type === "boolean",
  );

  // Boolean fast mode (e.g. Claude fastMode) or Select fast tier (e.g. Codex serviceTier with "fast" option)
  const booleanFastModeDescriptor =
    booleanDescriptors.find((d) => d.id === "fastMode" || d.id === "fast") ?? null;
  const selectFastModeDescriptor =
    selectDescriptors.find(
      (d) =>
        (d.id === "serviceTier" || d.id === "service_tier" || d.id === "tier") &&
        d.options.some((o) => (o.id ?? (o as any).value) === "fast"),
    ) ?? null;

  const leverDescriptor = booleanFastModeDescriptor ?? selectFastModeDescriptor ?? null;
  // Other on/off options (e.g. Ultracode) live beside the lever so rows keep their full name.
  const sideToggleDescriptors = booleanDescriptors.filter(
    (d) => d.id !== "fastMode" && d.id !== "fast",
  );
  const sidePrimarySelect = selectDescriptors.find(isReasoningSelectDescriptor);
  const sideSelectDescriptors = selectDescriptors.filter(
    (d) =>
      d.id !== sidePrimarySelect?.id &&
      d.id !== "serviceTier" &&
      d.id !== "service_tier" &&
      d.id !== "tier" &&
      !d.options.some((o) => (o.id ?? (o as any).value) === "fast" && d.options.length <= 2),
  );

  const isUltra = useMemo(() => {
    if (booleanFastModeDescriptor) {
      return booleanFastModeDescriptor.currentValue === true;
    }
    if (selectFastModeDescriptor) {
      const currentVal = getProviderOptionCurrentValue(selectFastModeDescriptor);
      return currentVal === "fast";
    }
    return false;
  }, [booleanFastModeDescriptor, selectFastModeDescriptor]);

  const commitDescriptors = useCallback(
    (next: ReadonlyArray<ProviderOptionDescriptor>) => {
      const selections = buildProviderOptionSelectionsFromDescriptors(next);
      props.onModelOptionsChange(selections);
    },
    [props],
  );

  const handleSelectChange = useCallback(
    (descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>, optionId: string) => {
      const isPromptInjected =
        descriptor.promptInjectedValues && descriptor.promptInjectedValues.length > 0;
      if (isPromptInjected && (descriptor.id === "effort" || descriptor.id === "reasoningEffort")) {
        props.onPromptChange(applyClaudePromptEffortPrefix(props.prompt, optionId));
      } else if (descriptor.id === "effort" || descriptor.id === "reasoningEffort") {
        if (isClaudeUltrathinkPrompt(props.prompt)) {
          props.onPromptChange(applyClaudePromptEffortPrefix(props.prompt, null));
        }
      }
      commitDescriptors(
        descriptors.map((d) =>
          d.id === descriptor.id && d.type === "select" ? { ...d, currentValue: optionId } : d,
        ),
      );
    },
    [commitDescriptors, descriptors, props],
  );

  const handleBooleanChange = useCallback(
    (descriptor: Extract<ProviderOptionDescriptor, { type: "boolean" }>, value: boolean) => {
      commitDescriptors(
        descriptors.map((d) =>
          d.id === descriptor.id && d.type === "boolean" ? { ...d, currentValue: value } : d,
        ),
      );
    },
    [commitDescriptors, descriptors],
  );

  const handleFastModeChange = useCallback(
    (value: boolean) => {
      if (booleanFastModeDescriptor) {
        handleBooleanChange(booleanFastModeDescriptor, value);
      } else if (selectFastModeDescriptor) {
        const defaultOpt =
          selectFastModeDescriptor.options.find(
            (o) => (o.id ?? (o as any).value) !== "fast" && o.isDefault,
          ) ??
          selectFastModeDescriptor.options.find((o) => (o.id ?? (o as any).value) !== "fast") ??
          selectFastModeDescriptor.options[0];
        const defaultVal =
          (defaultOpt ? (defaultOpt.id ?? (defaultOpt as any).value) : "default")?.toString() ??
          "default";
        const nextVal = value ? "fast" : defaultVal;
        handleSelectChange(selectFastModeDescriptor, nextVal);
      }
    },
    [booleanFastModeDescriptor, selectFastModeDescriptor, handleBooleanChange, handleSelectChange],
  );

  // Identify the primary select descriptor (reasoning effort)

  // Precompute option descriptors for models once to prevent redundant calculations during render
  const modelDescriptorsList = useMemo(() => {
    return models.map((m) => {
      const providerId = (m as any).providerId;
      if (providerId === "grok" || m.slug.toLowerCase().startsWith("grok")) {
        return [];
      }
      const caps = m.capabilities ?? EMPTY_CAPABILITIES;
      return [
        ...nativeThinkingDescriptor(m),
        ...getProviderOptionDescriptors({ caps, selections: undefined }),
      ].filter((d) => d.id !== "agent");
    });
  }, [models]);

  // Build union of reasoning stops dynamically from model capabilities via reasoningOrdering
  const globalStops = useMemo(() => {
    return collectReasoningChoices(modelDescriptorsList);
  }, [modelDescriptorsList]);

  const matrixMinWidthClass =
    globalStops.length >= 8
      ? "min-w-[40rem]"
      : globalStops.length >= 7
        ? "min-w-[37rem]"
        : globalStops.length >= 6
          ? "min-w-[34rem]"
          : "min-w-[30rem]";

  // Default shortlist: newest model per family (plus pinned/selected), unless the
  // user has curated this provider themselves or is searching.
  const providerPrefs =
    activeTab === "pinned" ? undefined : providerModelPreferences?.[activeTab as any];
  const userCurated =
    (providerPrefs?.hiddenModels?.length ?? 0) > 0 || (providerPrefs?.modelOrder?.length ?? 0) > 0;
  // Opt-in per provider (Settings → Providers → Models). While it is off the
  // picker keeps its usual shortlist.
  const favoritesFirst =
    activeTab !== "pinned" && isFavoritesFirst(providerModelPreferences, activeTab);
  const favoriteSlugs = useMemo(
    () => (activeTab === "pinned" ? [] : getFavoriteModels(providerModelPreferences, activeTab)),
    [activeTab, providerModelPreferences],
  );
  const keepSelectedModel = useCallback(
    (m: (typeof models)[number]) =>
      m.providerId === props.provider &&
      (m.slug === props.model ||
        (m.thinkingVariants?.some((v) => v.model.slug === props.model) ?? false)),
    [props.model, props.provider],
  );
  // How many models "Show favorites only" folds away again.
  const favoritesHiddenCount = useMemo(
    () =>
      favoritesFirst
        ? arrangeFavoritesFirst(models, favoriteSlugs, keepSelectedModel, false).hidden
        : 0,
    [favoritesFirst, favoriteSlugs, keepSelectedModel, models],
  );
  const curation = useMemo(() => {
    if (favoritesFirst && !searchQuery.trim()) {
      return arrangeFavoritesFirst(models, favoriteSlugs, keepSelectedModel, showAllModels);
    }
    if (activeTab === "pinned" || userCurated || searchQuery.trim() || showAllModels) {
      return { shown: models, hidden: 0 };
    }
    return curateModels(
      models,
      (m) => keepSelectedModel(m) || isPinnedModel(pinnedList, m.providerId, m.slug),
      SHORTLIST_LIMIT,
    );
  }, [
    activeTab,
    favoritesFirst,
    favoriteSlugs,
    keepSelectedModel,
    userCurated,
    searchQuery,
    showAllModels,
    models,
    pinnedList,
  ]);

  const filteredModels = curation.shown;
  const groupedModels = useMemo(() => {
    type Group = { id: string; name: string | null; items: Array<(typeof models)[number]> };
    if (searching || (activeTab === "pinned" && !groupPinnedByProvider)) {
      return [{ id: "all", name: null, items: filteredModels }];
    }
    const groups = new Map<string, Group>();
    for (const model of filteredModels) {
      const name = activeTab === "pinned" ? model.providerName : (model.subProvider ?? null);
      const id = activeTab === "pinned" ? model.providerId : JSON.stringify(name);
      const group = groups.get(id) ?? { id, name, items: [] };
      group.items.push(model);
      groups.set(id, group);
    }
    return [...groups.values()];
  }, [searching, activeTab, filteredModels, groupPinnedByProvider]);

  const showAccount = (id: ProviderPickerKind | "pinned") => {
    setSelectedTab(id);
    setSearchQuery("");
    setShowAllModels(false);
    setIsSearchOpen(false);
  };
  const onPickerKeyDown = useModelPickerKeyboard({
    rail: "vertical",
    account: activeTab,
    accounts: providerOptions
      .filter(({ value }) => !modelAccountBlock(getProviderSnapshot(props.providers, value)))
      .map(({ value }) => value),
    showAccount,
    query: searchQuery,
    openSearch: (initial) => {
      setSearchQuery(initial);
      setIsSearchOpen(true);
      searchInputRef.current?.focus();
    },
    close: () => setIsOpen(false),
    choose: (index, extend) => {
      const row = groupedModels.flatMap((group) => group.items)[index];
      if (!row) return;
      if (extend && props.onToggleModel) {
        const selected = props.multipleModels?.find(
          (item) =>
            item.instanceId === row.providerId &&
            row.thinkingVariants?.some((variant) => variant.model.slug === item.model),
        );
        props.onToggleModel(row.providerId, selected?.model ?? row.slug);
        return;
      }
      setModelAndOptions(row.providerId, row.slug);
      setIsOpen(false);
    },
  });

  const activeTabHeading = useMemo(() => {
    if (activeTab === "pinned") return "Pinned";
    return accountTitle(
      providerOptions.find((option) => option.value === activeTab)?.label ??
        activeTab.charAt(0).toUpperCase() + activeTab.slice(1),
      accounts.get(activeTab),
    );
  }, [activeTab, accounts, providerOptions]);
  const HeadingIcon = activeTab === "pinned" ? PinIcon : accountIconFor(activeTab);

  const triggerDisplay = useMemo(() => {
    const selected = getProviderModels(props.providers, props.provider).find(
      (model) => model.slug === props.model,
    );
    if (!selected) return { label: props.model || "Select model", effort: null };
    const selectedDescriptors = getProviderOptionDescriptors({
      caps: selected.capabilities ?? EMPTY_CAPABILITIES,
      selections: props.modelOptions,
    }).filter((descriptor) => descriptor.id !== "agent");
    const fast = selectedDescriptors.find(
      (descriptor) =>
        descriptor.type === "boolean" && (descriptor.id === "fastMode" || descriptor.id === "fast"),
    );
    const reasoning = selectedDescriptors.find(isReasoningSelectDescriptor);
    const effort = describeEffort(
      reasoning,
      settings.effortDisplay,
      (getProviderSnapshot(props.providers, props.provider)?.driver ?? props.provider) ===
        "claudeAgent" && isClaudeUltrathinkPrompt(props.prompt)
        ? "ultrathink"
        : undefined,
    );
    const parts = [selected.name];
    if (effort && !effort.bars) parts.push(effort.label);
    if (fast?.currentValue === true) parts.push("Fast");
    return { label: parts.join(" · "), effort };
  }, [
    props.providers,
    props.provider,
    props.model,
    props.modelOptions,
    props.prompt,
    settings.effortDisplay,
  ]);

  const activeColorIndex = useMemo(
    () =>
      Math.max(
        0,
        models.findIndex((m) => m.slug === activeModel?.slug),
      ),
    [models, activeModel],
  );
  const activeColor = modelColors[activeColorIndex % modelColors.length] ?? modelColors[0]!;

  const panelStyle = isUltra
    ? ({
        "--dynamic-ultra-hex": activeColor.hex,
        "--dynamic-ultra-rgb": activeColor.rgb,
      } as React.CSSProperties)
    : undefined;

  const ActiveIcon = accountIconFor(activeProvider);
  const activeAccount = accounts.get(activeProvider);

  return (
    <Menu open={isOpen} triggerId={triggerId} onOpenChange={setIsOpen}>
      <MenuTrigger
        id={triggerId}
        render={
          <Button
            size="sm"
            aria-label={props.ariaLabel}
            title={activeAccount?.label}
            aria-description={
              !props.labelOverride && (props.ariaLabel || triggerDisplay.effort?.bars)
                ? triggerDisplay.effort?.label
                : undefined
            }
            data-model-picker-trigger="true"
            disabled={props.disabled}
            variant="ghost"
            className={cn(
              "min-w-0 max-w-72 justify-start gap-2 overflow-hidden whitespace-nowrap px-2 text-muted-foreground/70 hover:text-foreground/80",
              props.triggerClassName,
            )}
          />
        }
      >
        <ActiveIcon aria-hidden="true" className="size-4 shrink-0" />
        {!props.labelOverride && activeAccount && activeAccount.total > 1 && (
          <span
            className="shrink-0 text-2xs tabular-nums text-muted-foreground"
            aria-label={activeAccount.label}
          >
            {activeAccount.ordinal}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">
          {props.labelOverride ?? triggerDisplay.label}
        </span>
        {!props.labelOverride && triggerDisplay.effort?.bars && (
          <ComposerEffortBars {...triggerDisplay.effort.bars} label={triggerDisplay.effort.label} />
        )}
        <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
      </MenuTrigger>
      <MenuPopup
        aria-label="Choose model"
        side={props.side ?? "top"}
        sideOffset={props.sideOffset ?? 8}
        align={props.align ?? "start"}
        alignOffset={props.alignOffset ?? 0}
        anchor={props.popupAnchorRef}
        collisionPadding={collisionPadding}
        className="w-auto max-w-[calc(100vw-32px)] p-0 bg-transparent"
      >
        <style>{COSMIC_KEYFRAMES}</style>
        <div
          onKeyDownCapture={onPickerKeyDown}
          data-fused-picker-panel="true"
          className="relative flex min-h-0 max-w-[calc(100vw-32px)] gap-6 rounded-lg overflow-hidden isolate border border-border bg-popover text-popover-foreground p-6 shadow-xl select-none"
          style={{
            ...panelStyle,
            maxHeight:
              "min(560px, var(--available-height, calc(100dvh - 48px)), calc(100dvh - 48px))",
          }}
        >
          {/* Provider Sidebar navigation on Left */}
          {(providerOptions.length > 1 ||
            pinnedModels.length > 0 ||
            AVAILABLE_PROVIDER_OPTIONS.length > 1) && (
            <div className="provider-usage-rail flex min-h-0 shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-border pr-6">
              {/* 📌 Pinned Models Tab */}
              <Tooltip key="pinned">
                <TooltipTrigger className="inline-flex shrink-0" render={<span />}>
                  <button
                    type="button"
                    aria-label="Pinned Models"
                    aria-pressed={activeTab === "pinned"}
                    data-picker-account="pinned"
                    onClick={() => showAccount("pinned")}
                    className={cn(
                      "relative flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted/40 border border-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground transition relative",
                      activeTab === "pinned" && "bg-accent border-border text-foreground shadow-xs",
                    )}
                  >
                    <PinIcon
                      aria-hidden="true"
                      className={cn(
                        "size-5 transition-colors",
                        activeTab === "pinned" ? "text-foreground" : "text-muted-foreground",
                      )}
                    />
                    {pinnedModels.length > 0 && (
                      <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-muted border border-border text-[9px] font-bold text-muted-foreground">
                        {pinnedModels.length}
                      </span>
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipPopup side="right" className="text-xs">
                  <span>Pinned Models</span>
                </TooltipPopup>
              </Tooltip>

              <div className="h-px w-full bg-border my-0.5" />

              {providerOptions.map((option) => {
                const OptionIcon = accountIconFor(option.value);
                const account = accounts.get(option.value);
                const optionTitle = accountTitle(option.label, account);
                const snapshot = getProviderSnapshot(props.providers, option.value);
                const usage = isOpen ? providerRailUsage(snapshot, usageNow) : null;
                const disabledReason = modelAccountBlock(snapshot);
                const notice = modelAccountNotice(snapshot);
                const disabled = disabledReason !== null;
                const isActive = option.value === activeTab;

                return (
                  <Tooltip key={option.value}>
                    <TooltipTrigger
                      delay={usage ? 180 : undefined}
                      className="inline-flex shrink-0"
                      render={<span />}
                    >
                      <button
                        type="button"
                        aria-label={optionTitle}
                        aria-description={notice ?? usage?.description}
                        data-picker-account={option.value}
                        aria-pressed={isActive}
                        disabled={disabled}
                        onClick={() => showAccount(option.value)}
                        className={cn(
                          "relative flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted/40 border border-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground transition focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring",
                          isActive && "bg-accent border-border text-foreground shadow-xs",
                          disabled && "cursor-not-allowed opacity-30",
                        )}
                      >
                        <OptionIcon aria-hidden="true" className="size-5" />
                        {account?.accent && (
                          <span
                            aria-hidden
                            data-account-accent
                            className="absolute -left-0.5 top-0.5 size-2 rounded-full ring-2 ring-popover"
                            style={{ backgroundColor: account.accent }}
                          />
                        )}
                        {usage && <ProviderUsageRing usage={usage} />}
                        {account && account.total > 1 ? (
                          <span
                            aria-hidden="true"
                            className="absolute bottom-0.5 -right-2.5 min-w-3.5 rounded-sm bg-background/80 px-0.5 text-center text-[9px] font-semibold leading-3.5 text-foreground"
                          >
                            {account.ordinal}
                          </span>
                        ) : null}
                      </button>
                    </TooltipTrigger>
                    <TooltipPopup
                      role="tooltip"
                      side="right"
                      sideOffset={usage ? 10 : 4}
                      className={cn("max-w-xs text-xs", usage && "provider-usage-popup")}
                    >
                      {notice && (disabled || !usage) ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="font-semibold text-foreground">{optionTitle}</span>
                          <span className="text-muted-foreground">{notice}</span>
                        </div>
                      ) : usage ? (
                        <ProviderUsageDetails title={optionTitle} usage={usage} />
                      ) : (
                        <span>{optionTitle}</span>
                      )}
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
              {props.onAddProvider && !props.lockedProvider ? (
                <Tooltip>
                  <TooltipTrigger className="inline-flex shrink-0" render={<span />}>
                    <button
                      type="button"
                      data-picker-account=""
                      aria-label="Add provider"
                      onClick={() => {
                        setIsOpen(false);
                        props.onAddProvider?.();
                      }}
                      className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-border text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring"
                    >
                      <PlusIcon aria-hidden className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipPopup side="right" className="text-xs">
                    Add provider
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          )}

          {/* Matrix Core containing model rows with horizontal aligned tracks */}
          <div className={cn("flex min-h-0 flex-col overflow-x-hidden", matrixMinWidthClass)}>
            {/* Top Toolbar: Provider Info / Model count, Minimizable Search & View toggles */}
            <div className="flex items-center justify-between h-11 mb-3 mr-6 shrink-0 select-none">
              {isSearchOpen || searchQuery ? (
                <div className="relative flex-1 flex items-center">
                  <SearchIcon
                    aria-hidden="true"
                    className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground/60 pointer-events-none"
                  />
                  <input
                    ref={searchInputRef}
                    data-picker-search
                    aria-label="Search models"
                    aria-controls={triggerId + "-results"}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    onKeyUp={(e) => e.stopPropagation()}
                    onKeyPress={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    placeholder="Search by model or account"
                    autoFocus
                    className="w-full h-9 pl-9 pr-8 text-xs bg-muted/40 hover:bg-muted/60 focus:bg-background border border-border/80 focus:border-ring rounded-xl outline-none text-foreground placeholder:text-muted-foreground/50 transition shadow-2xs font-sans"
                  />
                  <button
                    type="button"
                    aria-label="Close search"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSearchQuery("");
                      setIsSearchOpen(false);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    className="absolute right-2 top-1/2 -translate-y-1/2 size-6 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between w-full">
                  <div className="flex min-w-0 items-center gap-3">
                    <HeadingIcon aria-hidden="true" className="size-6 shrink-0 text-foreground" />
                    <h3
                      data-fused-provider-heading="true"
                      dir="auto"
                      title={activeTabHeading}
                      className="min-w-0 truncate py-1 pr-1 text-2xl sm:text-3xl font-normal tracking-tight text-foreground transition select-none"
                      style={{
                        fontFamily: "var(--font-section, var(--font-sans))",
                        fontStyle: "var(--font-section-style, italic)",
                      }}
                    >
                      {activeTabHeading}
                    </h3>
                    <span className="flex items-center justify-center min-w-6 h-6 px-2 text-xs font-semibold rounded-full bg-muted/70 border border-border/50 text-foreground/80 shadow-2xs">
                      {models.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {activeTab === "pinned" && pinnedModels.length > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleGroupPinnedByProvider();
                        }}
                        title={
                          groupPinnedByProvider
                            ? "Switch to flat model list (hide provider headers)"
                            : "Group models by provider headers"
                        }
                        className={cn(
                          "flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-all cursor-pointer border",
                          groupPinnedByProvider
                            ? "bg-primary/10 text-foreground hover:bg-primary/15 border-primary/25 shadow-2xs"
                            : "text-muted-foreground hover:text-foreground hover:bg-muted/50 border-border/40",
                        )}
                      >
                        <LayersIcon className="size-3.5" />
                        <span className="text-[11px]">
                          {groupPinnedByProvider ? "Grouped" : "Flat"}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsSearchOpen(true);
                      }}
                      title="Search models"
                      className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors cursor-pointer border border-border/40 hover:border-border/80 shadow-2xs"
                    >
                      <SearchIcon className="size-3.5" />
                      <span className="text-[11px]">Search</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Pinned header labels with border line strictly above the scrolling model rows */}
            {globalStops.length > 0 && (
              <div className="relative h-10 mb-2 mr-6 select-none border-b border-border/80 dark:border-white/10 shrink-0">
                {globalStops.map((stop, idx) => {
                  const words = formatThinkingHeaderWords(stop);
                  const fullLabel = words.join(" ");
                  return (
                    <div
                      key={stop.id}
                      title={fullLabel}
                      className={cn(
                        "absolute bottom-1.5 -translate-x-1/2 flex flex-col items-center justify-end text-center font-[family-name:var(--font-ui-meta)] text-[11px] font-medium transition-colors leading-[1.15] pointer-events-none px-0.5 text-muted-foreground",
                      )}
                      style={{
                        left: `calc(${MODEL_COLUMN_WIDTH_PX}px + ${TRACK_PADDING_PX}px + (100% - ${MODEL_COLUMN_WIDTH_PX}px - ${TRACK_PADDING_PX * 2}px) * ${idx / Math.max(1, globalStops.length - 1)})`,
                        width: `calc((100% - ${MODEL_COLUMN_WIDTH_PX}px - ${TRACK_PADDING_PX * 2}px) / ${Math.max(1, globalStops.length - 1)})`,
                      }}
                    >
                      {words.map((word, wIdx) => (
                        <span
                          key={wIdx}
                          className="block whitespace-nowrap text-center leading-[1.1]"
                        >
                          {word}
                        </span>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}

            <div
              id={triggerId + "-results"}
              data-fused-model-list="true"
              className="flex min-h-0 flex-1 flex-col overflow-y-auto pr-6 [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-foreground/15 hover:[&::-webkit-scrollbar-thumb]:bg-foreground/30 [&::-webkit-scrollbar-thumb]:rounded-full"
            >
              {props.onToggleModel && (
                <p className="mx-4 mb-1 text-[11px] leading-5 text-muted-foreground">
                  Shift-click or Shift+Enter to run in separate worktrees
                </p>
              )}
              {!searching && activeTab !== "pinned" && modelAccountNotice(activeSnapshot) ? (
                <p role="status" className="mx-4 mb-2 text-xs text-muted-foreground">
                  {modelAccountNotice(activeSnapshot)}
                </p>
              ) : null}
              {updateRequiredNotice && !searching ? (
                <p className="mx-3 mb-2 border-b border-border/50 px-1 pb-2 text-[11px] leading-snug text-muted-foreground">
                  {updateRequiredNotice}
                </p>
              ) : null}
              {!searching && activeTab === "pinned" && pinnedModels.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 px-4 text-center select-none">
                  <PinIcon className="size-8 text-muted-foreground/40 mb-2.5" />
                  <div className="text-xs font-semibold text-foreground">No Pinned Models Yet</div>
                  <div className="text-[11px] text-muted-foreground max-w-52 mt-1 leading-normal">
                    Click the pin icon next to any model to pin it to your pinned models list.
                  </div>
                </div>
              ) : filteredModels.length === 0 ? (
                <div
                  aria-live="polite"
                  className="flex flex-col items-center justify-center py-10 px-4 text-center select-none"
                  role="status"
                >
                  <SearchIcon className="size-6 text-muted-foreground/40 mb-2" />
                  <div className="text-xs font-semibold text-foreground">
                    {searching ? "No matching models found" : "No models available"}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {!searching ? emptyCatalogMessage : `No models match "${searchQuery}"`}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {groupedModels.map((group) => (
                    <div key={group.id} className="flex flex-col gap-1.5">
                      {group.name && (
                        <div className="cm-heading px-4 pt-2 pb-1 border-t border-border/40 mt-2 first:mt-0 first:border-t-0">
                          {group.name}
                        </div>
                      )}
                      {group.items.map((model) => {
                        const modelProvider = model.providerId;
                        const isFav = checkIsPinned(modelProvider, model.slug);
                        const isCurrentActive =
                          modelProvider === props.provider && model.slug === props.model;
                        return (
                          <ModelRow
                            key={JSON.stringify([modelProvider, model.slug])}
                            accountLabel={
                              searching || (activeTab === "pinned" && !groupPinnedByProvider)
                                ? model.providerName
                                : undefined
                            }
                            model={model}
                            isActive={isCurrentActive}
                            checked={props.multipleModels?.some(
                              (selection) =>
                                selection.instanceId === modelProvider &&
                                (selection.model === model.slug ||
                                  model.thinkingVariants?.some(
                                    (variant) => variant.model.slug === selection.model,
                                  )),
                            )}
                            onToggle={
                              props.onToggleModel
                                ? () => {
                                    const variant = resolveNativeThinkingSelection(
                                      model,
                                      undefined,
                                    );
                                    const selectedVariant = props.multipleModels?.find(
                                      (selection) =>
                                        selection.instanceId === modelProvider &&
                                        model.thinkingVariants?.some(
                                          (entry) => entry.model.slug === selection.model,
                                        ),
                                    );
                                    props.onToggleModel?.(
                                      modelProvider as ProviderPickerKind,
                                      (selectedVariant?.model ??
                                        (isCurrentActive
                                          ? props.model
                                          : variant.slug)) as ModelSlug,
                                      variant.options,
                                    );
                                  }
                                : undefined
                            }
                            ultra={isCurrentActive && isUltra}
                            activeTab={searching ? null : activeTab}
                            isFavorite={isFav}
                            onToggleFavorite={() => handleTogglePinned(modelProvider, model.slug)}
                            {...(isFavoritesFirst(providerModelPreferences, modelProvider)
                              ? {
                                  isProviderFavorite: isFavoriteModel(
                                    model,
                                    getFavoriteModels(providerModelPreferences, modelProvider),
                                  ),
                                  onToggleProviderFavorite: () =>
                                    handleToggleProviderFavorite(
                                      modelProvider,
                                      model.thinkingVariants?.find((variant) =>
                                        getFavoriteModels(
                                          providerModelPreferences,
                                          modelProvider,
                                        ).includes(variant.model.slug),
                                      )?.model.slug ?? model.slug,
                                    ),
                                }
                              : {})}
                            themeColor={
                              modelColors[models.indexOf(model) % modelColors.length] ??
                              modelColors[0]!
                            }
                            showModelColor={modelColors === THEME_COLORS}
                            selections={isCurrentActive ? props.modelOptions : undefined}
                            globalStops={globalStops}
                            prompt={props.prompt}
                            onPromptChange={props.onPromptChange}
                            onSelect={(nextOptions) => {
                              const next = resolveNativeThinkingSelection(model, nextOptions);
                              setModelAndOptions(
                                modelProvider as ProviderPickerKind,
                                next.slug,
                                next.options,
                              );
                            }}
                            onSelectChange={(descriptor, optionId) => {
                              if (descriptor.id !== NATIVE_THINKING_OPTION) {
                                handleSelectChange(descriptor, optionId);
                                return;
                              }
                              const next = resolveNativeThinkingSelection(
                                model,
                                props.modelOptions ?? undefined,
                                optionId,
                              );
                              // The folded row's own slug is one of the variants (e.g. High), so
                              // compare against the variant list, not the row slug, or picking that
                              // level would be ignored.
                              if (model.thinkingVariants?.some((v) => v.level === optionId)) {
                                setModelAndOptions(
                                  modelProvider as ProviderPickerKind,
                                  next.slug,
                                  next.options,
                                );
                              }
                            }}
                            onBooleanChange={handleBooleanChange}
                          />
                        );
                      })}
                    </div>
                  ))}
                  {curation.hidden > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllModels(true)}
                      className="mx-2 mt-1 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                    >
                      Show {curation.hidden} more {curation.hidden === 1 ? "model" : "models"}
                    </button>
                  )}
                  {favoritesFirst &&
                    showAllModels &&
                    !searchQuery.trim() &&
                    favoriteSlugs.length > 0 &&
                    favoritesHiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllModels(false)}
                        className="mx-2 mt-1 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                      >
                        Show favorites only
                      </button>
                    )}
                </div>
              )}
            </div>
          </div>

          {/* Interactive GSAP Pull-Cord Lamp Toggle on the Right */}
          {!searching &&
            (leverDescriptor ||
              sideToggleDescriptors.length > 0 ||
              sideSelectDescriptors.length > 0) && (
              // One column right of the divider: model on/off options and pickers on top, Fast mode below.
              <div className="flex w-40 shrink-0 flex-col items-stretch gap-3 self-stretch border-l border-border/50 px-3 py-4 dark:border-white/8">
                {(sideToggleDescriptors.length > 0 || sideSelectDescriptors.length > 0) && (
                  // Without a Fast mode lever below, the options sit in the middle of the column.
                  <div
                    className={cn(
                      "flex flex-col items-center gap-2",
                      !leverDescriptor && "flex-1 justify-center",
                    )}
                  >
                    {sideToggleDescriptors.map((descriptor) => (
                      <OptionToggle
                        key={descriptor.id}
                        id={descriptor.id}
                        label={descriptor.id === "thinking" ? "Think" : descriptor.label}
                        engaged={descriptor.currentValue === true}
                        onChange={(value) => handleBooleanChange(descriptor, value)}
                      />
                    ))}
                    {sideSelectDescriptors.map((descriptor) => {
                      const currentVal = getProviderOptionCurrentValue(descriptor);
                      const index = Math.max(
                        0,
                        descriptor.options.findIndex((o) => o.id === currentVal),
                      );
                      const next = descriptor.options[(index + 1) % descriptor.options.length];
                      const shown = descriptor.options[index]?.label ?? String(currentVal ?? "");
                      return (
                        <button
                          key={descriptor.id}
                          type="button"
                          title={`${descriptor.label}: ${shown} (click to cycle)`}
                          onClick={() => next && handleSelectChange(descriptor, next.id)}
                          className="flex min-w-0 items-center justify-between gap-2 self-stretch rounded-xl border border-border/60 bg-muted/30 px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-accent/50"
                        >
                          <span className="truncate text-muted-foreground">{descriptor.label}</span>
                          <span className="shrink-0 font-mono font-medium text-foreground">
                            {shown}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {leverDescriptor && (
                  <div className="flex flex-1 items-center justify-center">
                    <PullCordToggle
                      label={
                        leverDescriptor.id === "serviceTier" ||
                        leverDescriptor.id === "service_tier" ||
                        leverDescriptor.id === "tier"
                          ? "FAST MODE"
                          : leverDescriptor.label
                      }
                      engaged={isUltra}
                      themeColor={activeColor}
                      onChange={handleFastModeChange}
                    />
                  </div>
                )}
              </div>
            )}
        </div>
      </MenuPopup>
    </Menu>
  );
});

function isModelSourceBadgeEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem("tabs_debug_model_sources") === "true" ||
      window.localStorage.getItem("TABS_DEBUG_MODEL_SOURCES") === "true" ||
      Boolean((window as any).__TABS_DEBUG_MODEL_SOURCES__)
    );
  } catch {
    return false;
  }
}

// Provider defaults are metadata, not a disabled reasoning control.
const ModelReasoningStatus = memo(function ModelReasoningStatus({
  isActive,
}: {
  isActive: boolean;
}) {
  return (
    <span
      data-model-reasoning-status="true"
      title="This provider does not expose an adjustable reasoning level for this model"
      className={cn(
        "inline-flex shrink-0 whitespace-nowrap py-1 text-[10px] font-medium select-none",
        isActive ? "text-foreground/80" : "text-muted-foreground/65",
      )}
    >
      Model default
    </span>
  );
});

// ── ModelRow Component: aligned stops layout with compact dynamic heights
const ModelRow = memo(function ModelRow(props: {
  model: ThinkingModel;
  accountLabel: string | undefined;
  isActive: boolean;
  checked: boolean | undefined;
  onToggle: (() => void) | undefined;
  ultra: boolean;
  activeTab?: ProviderPickerKind | "pinned" | null;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  /** Only while the provider's "Favorites first" switch is on. */
  isProviderFavorite?: boolean;
  onToggleProviderFavorite?: () => void;
  themeColor: (typeof THEME_COLORS)[number];
  showModelColor: boolean;
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined;
  globalStops: ReadonlyArray<{ id: string; label: string }>;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  onSelect: (nextOptions?: ReadonlyArray<ProviderOptionSelection>) => void;
  onSelectChange: (
    descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>,
    optionId: string,
  ) => void;
  onBooleanChange: (
    descriptor: Extract<ProviderOptionDescriptor, { type: "boolean" }>,
    value: boolean,
  ) => void;
}) {
  const { sliderAnimationsEnabled, animatedTrackFillEnabled, nyanCatSliderMode } = useSettings();
  const isNyanActive = Boolean(props.ultra || nyanCatSliderMode);
  const providerId = (props.model as { providerId?: string }).providerId;
  const isGrok = providerId === "grok" || props.model.slug.toLowerCase().startsWith("grok");
  const caps = isGrok ? EMPTY_CAPABILITIES : (props.model.capabilities ?? EMPTY_CAPABILITIES);
  const hasGlobalStops = props.globalStops.length > 0;
  const contextWindowTokens =
    typeof (props.model as any).contextWindow === "number"
      ? (props.model as any).contextWindow
      : typeof props.model.contextWindowTokens === "number"
        ? props.model.contextWindowTokens
        : undefined;

  const contextWindowLabel = useMemo(() => {
    if (!contextWindowTokens || contextWindowTokens <= 0) return null;
    if (contextWindowTokens >= 1_000_000) {
      const millions = contextWindowTokens / 1_000_000;
      return `${millions % 1 === 0 ? millions.toFixed(0) : millions.toFixed(1)}M ctx`;
    }
    if (contextWindowTokens >= 1_000) {
      const k =
        contextWindowTokens % 1024 === 0
          ? contextWindowTokens / 1024
          : Math.round(contextWindowTokens / 1000);
      return `${k}k ctx`;
    }
    return `${contextWindowTokens} ctx`;
  }, [contextWindowTokens]);
  const descriptors = [
    ...nativeThinkingDescriptor(props.model),
    ...getProviderOptionDescriptors({
      caps,
      selections: props.isActive ? props.selections : undefined,
    }),
  ].filter((d) => d.id !== "agent");

  const selects = descriptors.filter(
    (d): d is Extract<ProviderOptionDescriptor, { type: "select" }> => d.type === "select",
  );

  const primarySelect = selects.find(isReasoningSelectDescriptor);

  const allowedOptionIds = useMemo(
    () =>
      primarySelect && primarySelect.type === "select"
        ? primarySelect.options
            .map((o) => (o.id ?? (o as any).value)?.toString())
            .filter((id): id is string => Boolean(id))
        : [],
    [primarySelect],
  );

  const currentStopId = useMemo(() => {
    if (!primarySelect) return null;
    return getProviderOptionCurrentValue(primarySelect);
  }, [primarySelect]);

  const currentStopIndex = useMemo(() => {
    if (!currentStopId) return -1;
    return props.globalStops.findIndex(
      (s) => s.id === currentStopId || (s as any).value === currentStopId,
    );
  }, [currentStopId, props.globalStops]);

  const nearestAvailable = useCallback(
    (targetIndex: number) => {
      if (allowedOptionIds.length === 0 || props.globalStops.length === 0) {
        return null;
      }
      let bestOptionId: string | null = null;
      let minDistance = Infinity;

      allowedOptionIds.forEach((optId) => {
        const idxInGlobal = props.globalStops.findIndex((s) => s.id === optId);
        if (idxInGlobal >= 0) {
          const dist = Math.abs(idxInGlobal - targetIndex);
          if (dist < minDistance) {
            minDistance = dist;
            bestOptionId = optId;
          }
        }
      });
      return bestOptionId;
    },
    [allowedOptionIds, props.globalStops],
  );

  const [localStopIndex, setLocalStopIndex] = useState<number | null>(null);
  const dragIndexRef = useRef<number | null>(null);

  const latestRef = useRef({
    isActive: props.isActive,
    onSelect: props.onSelect,
    onSelectChange: props.onSelectChange,
    descriptors,
    primarySelect,
  });
  useEffect(() => {
    latestRef.current = {
      isActive: props.isActive,
      onSelect: props.onSelect,
      onSelectChange: props.onSelectChange,
      descriptors,
      primarySelect,
    };
  });

  const handleTrackMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    const container = e.currentTarget as HTMLDivElement;
    dragIndexRef.current = null;

    const update = (clientX: number) => {
      const { primarySelect: curPrimary } = latestRef.current;

      if (!curPrimary || curPrimary.type !== "select") return;

      const rect = container.getBoundingClientRect();
      const padding = 20;
      const trackWidth = rect.width - padding * 2;
      const x = Math.max(0, Math.min(clientX - rect.left - padding, trackWidth));
      const percentage = trackWidth > 0 ? x / trackWidth : 0;

      const rawLevel = Math.round(percentage * (props.globalStops.length - 1));
      const resolvedOptionId = nearestAvailable(rawLevel);

      if (resolvedOptionId) {
        const finalIdx = props.globalStops.findIndex((o) => o.id === resolvedOptionId);
        const nextIdx = finalIdx >= 0 ? finalIdx : null;
        dragIndexRef.current = nextIdx;
        setLocalStopIndex(nextIdx);
      }
    };

    update(e.clientX);

    const onMouseMove = (moveEvent: MouseEvent) => {
      update(moveEvent.clientX);
    };

    const onMouseUp = () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);

      const {
        isActive: curActive,
        onSelect: curSelect,
        onSelectChange: curSelectChange,
        descriptors: curDescriptors,
        primarySelect: curPrimary,
      } = latestRef.current;

      const finalStopIdx = dragIndexRef.current;
      dragIndexRef.current = null;
      setLocalStopIndex(null);

      if (!curPrimary || curPrimary.type !== "select") {
        curSelect(undefined);
        return;
      }

      const finalOptionId =
        finalStopIdx !== null && finalStopIdx >= 0
          ? (props.globalStops[finalStopIdx]?.id ?? null)
          : null;

      if (!curActive) {
        const nextDescriptors = curDescriptors.map((d) =>
          d.id === curPrimary.id && d.type === "select" && finalOptionId
            ? { ...d, currentValue: finalOptionId }
            : d,
        );
        const selections = buildProviderOptionSelectionsFromDescriptors(nextDescriptors);
        curSelect(selections);
      } else if (finalOptionId) {
        curSelectChange(curPrimary, finalOptionId);
      }
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  const resolvedIndex = localStopIndex !== null ? localStopIndex : currentStopIndex;

  const percentage =
    props.globalStops.length > 1 && resolvedIndex >= 0
      ? (resolvedIndex / (props.globalStops.length - 1)) * 100
      : 0;

  const fillStyle: React.CSSProperties = props.ultra
    ? {
        width: `calc(20px + (100% - 40px) * ${percentage / 100})`,
        backgroundImage:
          "linear-gradient(90deg, var(--dynamic-ultra-hex)55, var(--dynamic-ultra-hex), #fff)",
        backgroundSize: "200% 100%",
        animation: "fmp-cosmic-gradient 3s linear infinite",
      }
    : animatedTrackFillEnabled
      ? {
          width: `calc(20px + (100% - 40px) * ${percentage / 100})`,
          backgroundColor: props.themeColor.hex,
          backgroundImage: `linear-gradient(90deg, transparent 0%, transparent 40%, rgba(255,255,255,0.03) 44%, rgba(255,255,255,0.08) 47%, rgba(255,255,255,0.16) 49%, rgba(255,255,255,0.28) 51%, rgba(255,255,255,0.16) 52%, rgba(255,255,255,0.06) 54%, transparent 58%, transparent 100%)`,
          backgroundSize: "300% 100%",
          animation: "fmp-cosmic-gradient 3s linear infinite",
        }
      : {
          width: `calc(20px + (100% - 40px) * ${percentage / 100})`,
          backgroundColor: props.themeColor.hex,
        };

  return (
    <div
      onClick={(event) => {
        if (event.shiftKey && props.onToggle) {
          props.onToggle();
          return;
        }
        if (!props.isActive || props.checked !== undefined)
          props.onSelect(props.isActive ? (props.selections ?? undefined) : undefined);
      }}
      className={cn(
        "cm-item group relative h-11 gap-0 p-0 select-none",
        !props.isActive && "cursor-pointer",
      )}
      data-picker-row
      data-active={props.isActive}
      aria-current={props.isActive ? "true" : undefined}
    >
      {props.ultra && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-70 mix-blend-overlay rounded-full overflow-hidden"
          style={{
            backgroundImage:
              "radial-gradient(circle at center, #fff 1px, transparent 1.5px), radial-gradient(circle at center, rgba(255,255,255,0.8) 1.5px, transparent 2px)",
            backgroundSize: "40px 40px, 30px 30px",
            backgroundPosition: "0 0, 15px 15px",
            animation: "fmp-cosmic-flow 15s linear infinite",
          }}
        />
      )}

      {/* Model Name + inline Segmented Sub-controls */}
      <div
        style={hasGlobalStops ? { width: `${MODEL_COLUMN_WIDTH_PX}px` } : undefined}
        className={cn(
          "pl-3.5 pr-2 flex items-center gap-1.5 min-w-0",
          hasGlobalStops ? "shrink-0" : "flex-1",
        )}
      >
        {props.onToggleFavorite && (
          <button
            type="button"
            title={props.isFavorite ? "Unpin model" : "Pin model"}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleFavorite?.();
            }}
            className="shrink-0 p-0.5 rounded-full hover:bg-muted transition-colors focus:outline-none dark:hover:bg-white/10"
          >
            <PinIcon
              className={cn(
                "size-3.5 transition",
                props.isFavorite
                  ? "fill-current text-amber-500 opacity-100 scale-100"
                  : "text-muted-foreground opacity-40 hover:opacity-100 hover:text-foreground dark:text-zinc-500 dark:hover:text-zinc-300 scale-90",
              )}
            />
          </button>
        )}
        {props.onToggleProviderFavorite && (
          <button
            type="button"
            title={props.isProviderFavorite ? "Remove from favorites" : "Add to favorites"}
            aria-label={
              props.isProviderFavorite
                ? `Remove ${props.model.name} from favorites`
                : `Add ${props.model.name} to favorites`
            }
            aria-pressed={props.isProviderFavorite === true}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleProviderFavorite?.();
            }}
            className="shrink-0 p-0.5 rounded-full hover:bg-muted transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:hover:bg-white/10"
          >
            <StarIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 transition",
                props.isProviderFavorite
                  ? "fill-current text-foreground opacity-100 scale-100"
                  : "text-muted-foreground opacity-40 hover:opacity-100 hover:text-foreground dark:text-zinc-500 dark:hover:text-zinc-300 scale-90",
              )}
            />
          </button>
        )}
        <button
          type="button"
          data-picker-result
          role={props.onToggle ? "menuitemcheckbox" : "menuitemradio"}
          aria-checked={props.checked ?? props.isActive}
          title={
            props.accountLabel ? props.model.name + " · " + props.accountLabel : props.model.name
          }
          aria-keyshortcuts={props.onToggle ? "Shift+Enter" : undefined}
          onKeyDown={(event) => {
            if (event.shiftKey && event.key === "Enter" && props.onToggle) {
              event.preventDefault();
              event.stopPropagation();
              props.onToggle();
            }
          }}
          className="min-w-0 cursor-pointer truncate rounded-sm text-left text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-ring"
          style={{
            color: props.isActive && props.showModelColor ? props.themeColor.hex : undefined,
          }}
        >
          <span title={props.model.name} className="block truncate pl-px">
            {getCleanModelName(props.model.name, props.activeTab ?? null)}
          </span>
          {props.accountLabel && (
            <span className="block truncate pl-px text-[11px] font-normal text-muted-foreground">
              {props.accountLabel}
            </span>
          )}
        </button>
        {(props.checked ?? props.isActive) ? (
          <CheckIcon aria-hidden="true" className="cm-item-check text-muted-foreground" />
        ) : null}
        {isModelSourceBadgeEnabled() &&
          (props.model.source === "inferred" || props.model.source === "remote-fallback") && (
            <span
              className="shrink-0 text-[8px] font-semibold tracking-wide uppercase px-1 py-0.5 rounded bg-amber-500/10 text-amber-500 border border-amber-500/20"
              title={`Model capability source: ${props.model.source}`}
            >
              auto
            </span>
          )}
      </div>

      {/* Horizontal aligned track container */}
      {primarySelect ? (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={handleTrackMouseDown}
          role="slider"
          tabIndex={0}
          aria-label={`${props.model.name} thinking level`}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, allowedOptionIds.length - 1)}
          aria-valuenow={Math.max(
            0,
            allowedOptionIds.indexOf(typeof currentStopId === "string" ? currentStopId : ""),
          )}
          aria-valuetext={primarySelect.options.find((o) => o.id === currentStopId)?.label}
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key))
              return;
            e.preventDefault();
            e.stopPropagation();
            const current = Math.max(
              0,
              allowedOptionIds.indexOf(typeof currentStopId === "string" ? currentStopId : ""),
            );
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? allowedOptionIds.length - 1
                  : Math.max(
                      0,
                      Math.min(
                        allowedOptionIds.length - 1,
                        current + (["ArrowRight", "ArrowUp"].includes(e.key) ? 1 : -1),
                      ),
                    );
            const id = allowedOptionIds[next];
            if (!id) return;
            if (props.isActive) props.onSelectChange(primarySelect, id);
            else
              props.onSelect(
                buildProviderOptionSelectionsFromDescriptors(
                  descriptors.map((d) =>
                    d.id === primarySelect.id ? { ...primarySelect, currentValue: id } : d,
                  ),
                ),
              );
          }}
          className="flex-1 relative h-full flex items-center px-5 cursor-grab active:cursor-grabbing"
        >
          {props.isActive && (
            <>
              {isNyanActive ? (
                /* Nyan Cat Unified Animated Rainbow + Running Cat Sprite */
                <div
                  className={cn(
                    "absolute top-1/2 -translate-y-1/2 left-1.5 h-[34px] pointer-events-none overflow-hidden z-20 select-none rounded-l-full",
                    sliderAnimationsEnabled &&
                      localStopIndex === null &&
                      "transition-[width] duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)]",
                  )}
                  style={{
                    width: `calc(44px + (100% - 40px) * ${percentage / 100})`,
                    maskImage: "linear-gradient(to right, transparent 0px, black 12px, black 100%)",
                    WebkitMaskImage:
                      "linear-gradient(to right, transparent 0px, black 12px, black 100%)",
                  }}
                >
                  <img
                    src={nyanCatSliderWideGif}
                    alt="Nyan Cat"
                    className="absolute right-0 top-1/2 -translate-y-1/2 h-[34px] max-w-none pointer-events-none select-none"
                  />
                </div>
              ) : (
                /* Standard Track Fill */
                <div className="absolute top-1/2 -translate-y-1/2 h-5 left-2.5 right-2.5 bg-foreground/5 dark:bg-white/5 rounded-full overflow-hidden pointer-events-none">
                  <div
                    className={cn(
                      "absolute inset-y-0 left-0 rounded-full overflow-hidden",
                      sliderAnimationsEnabled &&
                        localStopIndex === null &&
                        "transition duration-200",
                    )}
                    style={fillStyle}
                  >
                    {animatedTrackFillEnabled && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 opacity-40 mix-blend-overlay"
                        style={{
                          backgroundImage:
                            "radial-gradient(circle at center, #fff 1px, transparent 1.5px), radial-gradient(circle at center, rgba(255,255,255,0.8) 1.5px, transparent 2px)",
                          backgroundSize: "40px 40px, 30px 30px",
                          backgroundPosition: "0 0, 15px 15px",
                          animation: "fmp-cosmic-flow 15s linear infinite",
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Aligned stops: solid dots if supported, invisible if not (preserves layout) */}
          <div className="absolute top-1/2 -translate-y-1/2 left-5 right-5 flex justify-between pointer-events-none z-10">
            {props.globalStops.map((stop, oIdx) => {
              const isSupported =
                allowedOptionIds.includes(stop.id) ||
                allowedOptionIds.includes((stop as any).value);
              const isDotActive = props.isActive && oIdx <= resolvedIndex;
              const isUnderRainbow = isNyanActive && props.isActive && oIdx <= resolvedIndex;
              return (
                <div
                  key={stop.id}
                  className={cn(
                    "size-1.5 rounded-full transition-colors",
                    isSupported ? "bg-foreground/30 dark:bg-zinc-600" : "opacity-0",
                    isDotActive &&
                      isSupported &&
                      (props.ultra ? "bg-white/70" : "bg-foreground/60 dark:bg-white/30"),
                    isUnderRainbow && "opacity-0",
                  )}
                />
              );
            })}
          </div>

          {/* Draggable thumb (only in standard mode, since Nyan Cat is built into the unified sprite) */}
          {props.isActive && !isNyanActive && (
            <div
              className={cn(
                "absolute top-1/2 -translate-y-1/2 size-7 bg-popover text-popover-foreground border border-border/60 rounded-full shadow-md z-20 pointer-events-none dark:bg-white dark:border-0 dark:shadow-lg",
                sliderAnimationsEnabled &&
                  localStopIndex === null &&
                  "transition-[left] duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)]",
              )}
              style={{
                left: `calc(20px + (100% - 40px) * ${percentage / 100} - 14px)`,
              }}
            />
          )}
        </div>
      ) : hasGlobalStops ? (
        <div className="flex-1 flex items-center justify-center px-4 pointer-events-none select-none">
          <ModelReasoningStatus isActive={props.isActive} />
        </div>
      ) : (
        <div className="shrink-0 pr-3.5 pl-2 flex items-center gap-2 select-none">
          {contextWindowLabel && (
            <span className="font-[family-name:var(--font-ui-meta)] text-[11px] tabular-nums text-muted-foreground hidden sm:inline-block px-1.5 py-0.5 rounded-small bg-muted/20 border border-border/30">
              {contextWindowLabel}
            </span>
          )}
          <ModelReasoningStatus isActive={props.isActive} />
        </div>
      )}
    </div>
  );
});

// ── PullCordToggle Component: Interactive GSAP Pull-Cord Lamp Toggle for Fast Mode
const PullCordToggle = memo(function PullCordToggle(props: {
  label: string;
  engaged: boolean;
  themeColor: (typeof THEME_COLORS)[number];
  onChange: (value: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const bulbRef = useRef<HTMLDivElement>(null);
  const cordRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const startYRef = useRef(0);
  const currentPullYRef = useRef(0);

  // Elastic pull animation on trigger
  const triggerSnap = useCallback(
    (nextState: boolean) => {
      props.onChange(nextState);

      // Squeeze and pop on the bulb
      if (bulbRef.current) {
        gsap.killTweensOf(bulbRef.current);
        gsap
          .timeline()
          .to(bulbRef.current, { scale: 0.93, duration: 0.08, ease: "power1.in" })
          .to(bulbRef.current, { scale: 1.08, duration: 0.18, ease: "power2.out" })
          .to(bulbRef.current, { scale: 1, duration: 0.4, ease: "elastic.out(1.5, 0.4)" });
      }

      // Snap the cord and knob back with elastic spring
      if (cordRef.current && knobRef.current) {
        gsap.killTweensOf([cordRef.current, knobRef.current]);
        gsap.to(cordRef.current, {
          scaleY: 1,
          duration: 0.8,
          ease: "elastic.out(1.3, 0.3)",
        });
        gsap.to(knobRef.current, {
          y: 0,
          duration: 0.8,
          ease: "elastic.out(1.3, 0.3)",
        });
      }
    },
    [props],
  );

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    startYRef.current = e.clientY;
    currentPullYRef.current = 0;

    if (cordRef.current && knobRef.current) {
      gsap.killTweensOf([cordRef.current, knobRef.current]);
    }

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const deltaY = Math.max(0, Math.min(36, moveEvent.clientY - startYRef.current));
      currentPullYRef.current = deltaY;

      if (cordRef.current && knobRef.current) {
        const scaleFactor = 1 + deltaY / 48;
        gsap.to(cordRef.current, { scaleY: scaleFactor, duration: 0.05, overwrite: "auto" });
        gsap.to(knobRef.current, { y: deltaY, duration: 0.05, overwrite: "auto" });
      }
    };

    const onMouseUp = (upEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);

      const deltaY = Math.max(0, upEvent.clientY - startYRef.current);
      const isClick = Math.abs(upEvent.clientY - startYRef.current) < 4;

      if (isClick) {
        // Quick click: quick pull down then elastic rebound
        if (cordRef.current && knobRef.current) {
          gsap
            .timeline()
            .to(cordRef.current, { scaleY: 1.45, duration: 0.1, ease: "power2.out" })
            .to(cordRef.current, { scaleY: 1, duration: 0.75, ease: "elastic.out(1.3, 0.3)" }, 0.1);
          gsap
            .timeline()
            .to(knobRef.current, { y: 22, duration: 0.1, ease: "power2.out" })
            .to(knobRef.current, { y: 0, duration: 0.75, ease: "elastic.out(1.3, 0.3)" }, 0.1);
        }
        triggerSnap(!props.engaged);
      } else if (deltaY > 10) {
        // Dragged past threshold: toggle state
        triggerSnap(!props.engaged);
      } else {
        // Cancel drag without toggling
        if (cordRef.current && knobRef.current) {
          gsap.to(cordRef.current, { scaleY: 1, duration: 0.5, ease: "elastic.out(1.2, 0.3)" });
          gsap.to(knobRef.current, { y: 0, duration: 0.5, ease: "elastic.out(1.2, 0.3)" });
        }
      }
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  const isLightOn = props.engaged;

  return (
    <div className="flex w-[88px] flex-col items-center justify-center select-none shrink-0">
      {/* Top Header Badge */}
      <div className="flex flex-col items-center gap-1 mb-2">
        <span
          className={cn(
            "text-[9.5px] font-mono font-bold tracking-widest uppercase transition-colors duration-300",
            isLightOn ? "text-amber-500 dark:text-amber-400" : "text-muted-foreground/50",
          )}
        >
          {isLightOn ? "Fast" : "Fast mode"}
        </span>
      </div>

      {/* Pull-Cord Lamp Container */}
      <div
        ref={containerRef}
        role="switch"
        aria-checked={isLightOn}
        aria-label="Fast mode pull cord toggle"
        tabIndex={0}
        onMouseDown={onMouseDown}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            if (cordRef.current && knobRef.current) {
              gsap
                .timeline()
                .to(cordRef.current, { scaleY: 1.45, duration: 0.1, ease: "power2.out" })
                .to(
                  cordRef.current,
                  { scaleY: 1, duration: 0.75, ease: "elastic.out(1.3, 0.3)" },
                  0.1,
                );
              gsap
                .timeline()
                .to(knobRef.current, { y: 22, duration: 0.1, ease: "power2.out" })
                .to(knobRef.current, { y: 0, duration: 0.75, ease: "elastic.out(1.3, 0.3)" }, 0.1);
            }
            triggerSnap(!props.engaged);
          }
        }}
        className="relative flex flex-col items-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-xl p-2 select-none"
      >
        {/* Glowing Bulb without any top cap */}
        <div
          ref={bulbRef}
          className={cn(
            "relative size-12 rounded-full transition-all duration-500 ease-out border",
            isLightOn
              ? "border-amber-300/80"
              : "border-border/60 shadow-[inset_0_2px_4px_rgba(0,0,0,0.3)]",
          )}
          style={{
            background: isLightOn
              ? "radial-gradient(circle at 35% 30%, #ffffff 0%, #fbbf24 55%, #d97706 100%)"
              : "radial-gradient(circle at 35% 30%, #475569 0%, #1e293b 100%)",
          }}
        >
          {/* Bulb Filament / Reflection */}
          <div
            className={cn(
              "absolute top-2.5 left-2.5 size-3 rounded-full transition-opacity duration-300 pointer-events-none",
              isLightOn ? "bg-white/80 blur-[0.5px]" : "bg-white/15",
            )}
          />
        </div>

        {/* Hanging Pull Cord */}
        <div
          ref={cordRef}
          className="w-0.5 h-12 bg-zinc-400 dark:bg-zinc-500 origin-top shadow-xs"
        />

        {/* Pull Knob / Bead */}
        <div
          ref={knobRef}
          className={cn(
            "size-4.5 rounded-full border border-zinc-400 dark:border-zinc-500 shadow-md flex items-center justify-center -mt-0.5",
            isLightOn
              ? "bg-gradient-to-b from-amber-400 to-amber-600 border-amber-300"
              : "bg-gradient-to-b from-zinc-300 to-zinc-500 dark:from-zinc-600 dark:to-zinc-800",
          )}
        >
          <div className="size-1.5 rounded-full bg-white/40 shadow-inner" />
        </div>

        {/* Bottom Status / Tag */}
        <div
          className={cn(
            "mt-2.5 text-[8.5px] font-mono font-bold tracking-widest uppercase transition duration-300",
            isLightOn
              ? "text-amber-500 dark:text-amber-400 font-extrabold"
              : "text-muted-foreground/60",
          )}
        >
          {isLightOn ? "ON" : "PULL"}
        </div>
      </div>
    </div>
  );
});

const COSMIC_KEYFRAMES = `
@keyframes fmp-cosmic-gradient {
  0% { background-position: 200% 0%; }
  100% { background-position: -100% 0%; }
}
@keyframes fmp-cosmic-flow {
  0% { background-position: 0 0; }
  100% { background-position: 0 400px; }
}
@keyframes fmp-rainbow-shift {
  0% { background-position: 0% 50%; }
  100% { background-position: 200% 50%; }
}
@keyframes fmp-rainbow-glow {
  0%, 100% { filter: drop-shadow(0 0 8px rgba(255, 105, 180, 0.6)) drop-shadow(0 0 14px rgba(0, 220, 255, 0.4)); }
  50% { filter: drop-shadow(0 0 14px rgba(255, 230, 0, 0.8)) drop-shadow(0 0 20px rgba(255, 105, 180, 0.6)); }
}
`;

/** Each on/off option gets its own tint, the way each surface does. */
const OPTION_TOGGLE_TINTS: Record<string, string> = {
  ultracode: "#a78bfa",
  thinking: "#ffc46b",
};

/**
 * An on/off model option (Ultracode, Think) as plain words, lettered like the
 * surface launcher: light italic at rest, upright and bold on hover, and filled
 * with its tint while it is on.
 */
const OptionToggle = memo(function OptionToggle(props: {
  id: string;
  label: string;
  engaged: boolean;
  onChange: (value: boolean) => void;
}) {
  const tint = OPTION_TOGGLE_TINTS[props.id.toLowerCase()] ?? "#6aa8ff";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.engaged}
      aria-label={props.label}
      onClick={(event) => {
        event.stopPropagation();
        props.onChange(!props.engaged);
      }}
      onPointerDown={(event) => event.stopPropagation()}
      data-engaged={props.engaged ? "true" : "false"}
      style={{ "--option-tint": tint } as React.CSSProperties}
      className="option-toggle w-fit select-none rounded-full px-3.5 outline-none focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="option-toggle-label">{props.label}</span>
    </button>
  );
});
