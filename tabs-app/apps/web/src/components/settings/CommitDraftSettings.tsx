import { ProviderInstanceId, type ListTextGeneratorModelsResult } from "@tabs/contracts";
import { useState } from "react";
import { ensureNativeApi } from "../../nativeApi";
import { Button } from "../ui/button";
import { SimpleSelect } from "../ui/simple-select";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { renderMessageSlot, useT } from "../../i18n/I18nProvider";
import { DebouncedSettingsInput } from "./DebouncedSettingsInput";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

export function CommitDraftSettings() {
  const t = useT();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const [catalog, setCatalog] = useState<ListTextGeneratorModelsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setCatalog(
        await ensureNativeApi().server.listTextGeneratorModels({
          id: ProviderInstanceId.make("ollama"),
        }),
      );
    } catch {
      setCatalog(null);
      setError(t("This server could not list installed models."));
    } finally {
      setLoading(false);
    }
  };
  const status = loading
    ? t("Looking for installed models…")
    : (error ??
      (catalog?.available === false
        ? t("Start Ollama on the server to list its installed models.")
        : catalog?.models.length === 0
          ? t("Ollama has no eligible installed models.")
          : catalog?.truncated
            ? t("Showing the first 250 installed models.")
            : ""));
  return (
    <SettingsSection title={t("Local Git generation")}>
      <SettingsRow
        title={t("Git writing model")}
        description={t(
          "Runs through Ollama on this computer. The default qwen3:1.7b model is about 1.4 GB and needs no API key. Commit messages, pull request drafts and diff summaries run locally without OpenRouter.",
        )}
        control={
          <DebouncedSettingsInput
            aria-label={t("Local Git generation model")}
            value={settings.commitDraftLocalModel}
            onPersist={(commitDraftLocalModel) =>
              updateSettings({
                commitDraftLocalModel: commitDraftLocalModel.trim() || "qwen3:1.7b",
              })
            }
            placeholder="qwen3:1.7b"
            spellCheck={false}
          />
        }
      >
        <p
          className="mt-2.5 text-xs text-muted-foreground/80 leading-relaxed font-normal"
          style={{
            fontFamily: "var(--font-supporting, var(--font-sans))",
            fontWeight: "var(--font-supporting-weight, 400)" as React.CSSProperties["fontWeight"],
          }}
        >
          {renderMessageSlot(
            t(
              "Start Ollama, then download the model once with {command}. These preferences apply across your workspaces. Generation never stages or commits files.",
            ),
            "command",
            <code className="font-mono text-[11px] bg-muted/60 px-1 py-0.5 rounded-small border border-border/40">
              ollama pull qwen3:1.7b
            </code>,
          )}
        </p>
      </SettingsRow>
      <SettingsRow
        title={t("Installed Ollama models")}
        description={t("Choose a downloaded model for local Git generation.")}
        status={<span role="status">{status}</span>}
        control={
          <div className="flex flex-wrap items-center gap-2">
            {catalog && catalog.models.length > 0 ? (
              <SimpleSelect
                aria-label={t("Installed Ollama model")}
                value={settings.commitDraftLocalModel}
                onValueChange={(commitDraftLocalModel) =>
                  void updateSettings({ commitDraftLocalModel })
                }
                options={catalog.models.map(({ id, name }) => ({ value: id, label: name }))}
                placeholder={t("Choose a model")}
              />
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void load()}
            >
              {catalog ? t("Refresh models") : t("Find installed models")}
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
