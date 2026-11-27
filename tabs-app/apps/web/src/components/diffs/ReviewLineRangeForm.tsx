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
      className="flex flex-wrap items-end gap-2 border-b border-border/60 p-2"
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
        <fieldset className="flex gap-2 text-xs">
          <legend className="mb-1">Side</legend>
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
      <label className="grid gap-1 text-xs">
        First line
        <Input
          name="start"
          type="number"
          min={1}
          defaultValue={defaultRange?.start}
          required
          autoFocus
          aria-describedby={fieldDescription}
          className="h-7 w-20"
        />
      </label>
      <label className="grid gap-1 text-xs">
        Last line
        <Input
          name="end"
          type="number"
          min={1}
          defaultValue={defaultRange?.end}
          aria-describedby={fieldDescription}
          className="h-7 w-20"
        />
      </label>
      <Button type="submit" size="xs">
        Continue
      </Button>
      <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      {invalid && (
        <p id={errorId} role="alert" className="basis-full text-xs">
          {invalidRangeMessage}
        </p>
      )}
    </form>
  );
}
