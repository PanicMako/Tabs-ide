import type { ProviderAuthMethod } from "@tabs/contracts";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Button } from "../ui/button";
import { RedactedSensitiveText } from "./RedactedSensitiveText";

/** Keep account addresses off screen until the user requests them. */
export function AccountAddress({ email }: { email: string }) {
  return (
    <RedactedSensitiveText
      key={email}
      value={email}
      ariaLabel="Toggle account email visibility"
      revealTooltip="Show account email"
      hideTooltip="Hide account email"
    />
  );
}

export function CodexSavedSignIns({
  methods,
  selected,
  onSelect,
  disabled,
  onRemove,
}: {
  methods: readonly ProviderAuthMethod[];
  selected: string;
  onSelect: (id: string) => void;
  disabled: boolean;
  onRemove: (id: string) => void;
}) {
  return (
    <RadioGroup
      aria-label="ChatGPT account"
      value={selected}
      className="max-h-52 gap-0 divide-y divide-border/60 overflow-y-auto"
      onValueChange={(value) => onSelect(String(value))}
      disabled={disabled}
    >
      {methods.map((method, index) => {
        const label =
          method.id === "chatgpt-change-account"
            ? "Use a different account"
            : method.accountEmail
              ? method.name
                  .replace(method.accountEmail, "")
                  .replace(/^\s*·\s*/u, "")
                  .trim() || `Connection ${index + 1}`
              : method.name;
        return (
          <div key={method.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm">
              <Radio value={method.id} aria-label={label} />
              <bdi className="truncate">{label}</bdi>
            </label>
            {method.accountEmail && <AccountAddress email={method.accountEmail} />}
            {method.canRemove === true && (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`Remove ${label}`}
                onClick={() => onRemove(method.id)}
              >
                Remove
              </Button>
            )}
          </div>
        );
      })}
    </RadioGroup>
  );
}
