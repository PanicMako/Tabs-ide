import { useEffect, useMemo, useState } from "react";

import {
  connectedEnvironmentIds,
  environmentConfig,
  environmentKind,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { weightFor } from "~/lib/loadBalancing";
import type { Machine } from "./useMachines";

export interface BalanceMachine {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  /** Percent of new conversations this machine is expected to get, or null when out of rotation. */
  readonly share: number | null;
  /** Expected conversations out of the next ten, rounded so the ten always add up. */
  readonly nextTen: number;
}

/** Expected shares from weights. Selection in the app is a weighted random pick, so these are odds, not a sequence. */
export function expectedShares(
  candidates: ReadonlyArray<{ id: string; weight: number }>,
  of = 10,
): Array<{ id: string; share: number | null; count: number }> {
  const total = candidates.reduce((sum, c) => sum + Math.max(0, c.weight), 0);
  if (total === 0) return candidates.map((c) => ({ id: c.id, share: null, count: 0 }));
  const raw = candidates.map((c) => ({
    id: c.id,
    share: c.weight > 0 ? (100 * c.weight) / total : 0,
    exact: (of * Math.max(0, c.weight)) / total,
  }));
  const counts = raw.map((r) => Math.floor(r.exact));
  let left = of - counts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, rem: r.exact - Math.floor(r.exact) }))
    .toSorted((a, b) => b.rem - a.rem);
  for (const { i } of order) {
    if (left <= 0) break;
    if (raw[i]!.exact > 0) {
      counts[i]! += 1;
      left -= 1;
    }
  }
  return raw.map((r, i) => ({
    id: r.id,
    share: r.exact > 0 ? Math.round(r.share) : null,
    count: counts[i]!,
  }));
}

/** The same settings, machines and weights LoadBalancingSettings reads and writes. */
export function useLoadBalancing() {
  const enabled = useSettings((settings) => settings.loadBalancingEnabled);
  const weights = useSettings((settings) => settings.loadBalancingWeights) as Record<
    string,
    number
  >;
  const { updateSettings } = useUpdateSettings();
  const [revision, setRevision] = useState(0);
  useEffect(() => onEnvironmentApiRegistryEvent(() => setRevision((value) => value + 1)), []);

  const base = useMemo(
    () =>
      connectedEnvironmentIds()
        .filter((id) => environmentKind(id) === "tabs")
        .map((id) => ({ id, label: environmentConfig(id)?.environment.label ?? id })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision],
  );

  const machines = useMemo<readonly BalanceMachine[]>(() => {
    const withWeights = base.map((m) => ({ ...m, weight: weightFor(weights, m.id) }));
    const shares = expectedShares(withWeights);
    return withWeights.map((m, i) => ({
      id: m.id,
      label: m.label,
      weight: m.weight,
      share: shares[i]?.share ?? null,
      nextTen: shares[i]?.count ?? 0,
    }));
  }, [base, weights]);

  const setEnabled = (checked: boolean) => updateSettings({ loadBalancingEnabled: checked });
  const setWeight = (id: string, raw: number) => {
    const next = Math.min(100, Math.max(0, Math.round(raw)));
    if (Number.isFinite(next))
      void updateSettings({ loadBalancingWeights: { ...weights, [id]: next } });
  };
  /** The saved weight for any machine, connected or not, so a weight of 0 never hides it. */
  const storedWeight = (id: string) => weightFor(weights, id);
  return {
    enabled,
    machines,
    available: machines.length >= 2,
    setEnabled,
    setWeight,
    storedWeight,
  };
}

/** Whether balancing would send a new conversation to this machine, and if not, why. */
export function takesNewConversations(
  row: Machine,
  balance: { enabled: boolean; available: boolean; machines: readonly BalanceMachine[] },
): { yes: boolean; why: string } {
  if (row.kind === "t3") return { yes: false, why: "Choose T3 Code machines manually" };
  if (!row.connected) return { yes: false, why: "not connected" };
  const mine = balance.machines.find((m) => m.id === row.id);
  if (!balance.available) return { yes: true, why: "only connected Tabs machine" };
  if (!balance.enabled) return { yes: false, why: "balancing is off, you pick the machine" };
  if (!mine || mine.weight === 0) return { yes: false, why: "routing priority is 0" };
  return {
    yes: true,
    why: row.mismatch
      ? "older Tabs version, still in rotation"
      : `${mine.share ?? 0}% of new conversations`,
  };
}
