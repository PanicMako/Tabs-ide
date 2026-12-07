import type { SelectedLineRange } from "@pierre/diffs";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function ReviewLineRangeForm({
  sides,
  defaultRange,
  invalidRangeMessage,
  onSubmit,
  onCancel,
}: {
  sides?: { additions: boolean; deletions: boolean };
  defaultRange?: Pick<SelectedLineRange, "start" | "end">;
  invalidRangeMessage: string;
  onSubmit: (range: SelectedLineRange) => boolean;
  onCancel: () => void;
}) {
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);
  const fieldDescription = invalid ? errorId : undefined;
  return (
    <form
      className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-border/50 px-3 py-2.5 [font-family:var(--font-supporting,var(--font-sans))]"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const start = Number(data.get("start"));
        const end = data.get("end") ? Number(data.get("end")) : start;
        const side = data.get("side") === "deletions" ? "deletions" : "additions";
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 1 ||
          end < 1 ||
          !onSubmit({ start, end, ...(sides ? { side } : {}) })
        ) {
          setInvalid(true);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCancel();
      }}
    >
      {sides && (
        <fieldset className="flex gap-3 text-xs">
          <legend className="mb-1 text-[11px] text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]">
            Side
          </legend>
          {sides.additions && (
            <label className="flex items-center gap-1">
              <input type="radio" name="side" value="additions" defaultChecked />
              After changes
            </label>
          )}
          {sides.deletions && (
            <label className="flex items-center gap-1">
              <input type="radio" name="side" value="deletions" defaultChecked={!sides.additions} />
              Before changes
            </label>
          )}
        </fieldset>
      )}
      <label className="grid gap-1 text-[11px] text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]">
        First line
        <Input
          name="start"
          type="number"
          min={1}
          defaultValue={defaultRange?.start}
          required
          autoFocus
          aria-describedby={fieldDescription}
          className="h-8 w-20 text-foreground"
        />
      </label>
      <label className="grid gap-1 text-[11px] text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]">
        Last line
        <Input
          name="end"
          type="number"
          min={1}
          defaultValue={defaultRange?.end}
          aria-describedby={fieldDescription}
          className="h-8 w-20 text-foreground"
        />
      </label>
      <div className="ml-auto flex items-center gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm">
          Continue
        </Button>
      </div>
      {invalid && (
        <p id={errorId} role="alert" className="basis-full text-xs text-destructive-foreground">
          {invalidRangeMessage}
        </p>
      )}
    </form>
  );
}
