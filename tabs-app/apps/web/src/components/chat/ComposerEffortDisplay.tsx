import type { EffortDisplay, ProviderOptionDescriptor } from "@tabs/contracts";
import { getProviderOptionCurrentValue } from "@tabs/shared/model";

const NAMED_LEVELS = new Set(["ultracode", "max", "default", "ultra"]);
const OFF_LEVELS = new Set(["off", "none"]);
const MAX_BARS = 7;

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;

export function describeEffort(
  descriptor: SelectDescriptor | null | undefined,
  display: EffortDisplay,
  override?: string,
) {
  if (!descriptor) return null;
  const current = override ?? getProviderOptionCurrentValue(descriptor);
  if (typeof current !== "string") return null;
  const label = descriptor.options.find((option) => option.id === current)?.label;
  if (!label) return null;
  const special = new Set([...NAMED_LEVELS, ...(descriptor.promptInjectedValues ?? [])]);
  const levels = descriptor.options.filter((option) => !special.has(option.id));
  if (
    display === "label" ||
    special.has(current) ||
    levels.length < 2 ||
    levels.length > MAX_BARS
  ) {
    return { label, bars: null };
  }
  const index = levels.findIndex((option) => option.id === current);
  if (index < 0) return { label, bars: null };
  const startsAtOff = OFF_LEVELS.has(levels[0]!.id);
  return {
    label,
    bars: { count: levels.length - Number(startsAtOff), filled: index + Number(!startsAtOff) },
  };
}

export function ComposerEffortBars({
  count,
  filled,
  label,
}: {
  count: number;
  filled: number;
  label: string;
}) {
  const maxHeight = 12;
  const heightStep = Math.max(1, Math.round(maxHeight / 2 / Math.max(count - 1, 1)));
  return (
    <span aria-hidden="true" title={label} className="inline-flex h-3 shrink-0 items-end gap-0.5">
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className="w-0.5 rounded-small bg-current"
          style={{
            height: maxHeight - (count - 1 - index) * heightStep,
            opacity: index < filled ? 1 : 0.4,
          }}
        />
      ))}
    </span>
  );
}
