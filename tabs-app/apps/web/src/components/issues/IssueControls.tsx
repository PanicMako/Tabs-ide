import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function Failure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2">
      <p role="alert" className="min-w-0 flex-1 wrap-anywhere text-sm text-destructive">
        {error instanceof Error ? error.message : "The issue request failed."}
      </p>
      {onRetry && (
        <Button onClick={onRetry} variant="ghost" size="sm">
          Retry
        </Button>
      )}
    </div>
  );
}

export function TrackerSelect<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      disabled={disabled}
      items={options}
      value={value}
      onValueChange={(next) => next !== null && onChange(next)}
    >
      <SelectTrigger size="sm" aria-label={label} className="w-auto min-w-0 max-w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {options.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
