import React from "react";
import {
  hostPressureAgentUsage,
  hostPressureCulprit,
  hostPressureExplanation,
  hostPressureRanking,
  hostPressureTitle,
  type HostPressure,
  type HostPressureAgent,
  type StrainedHostPressure,
} from "./hostPressure";

export interface HostPressureWarningProps {
  readonly strained: ReadonlyArray<StrainedHostPressure>;
  readonly formatBytes: (bytes: number) => string;
}

/** Machine-level host pressure warnings: one section per strained machine. */
export function HostPressureWarning(props: HostPressureWarningProps) {
  if (props.strained.length === 0) return null;
  return (
    <div data-testid="host-pressure-warning">
      {props.strained.map((entry) => (
        <section key={entry.environmentId} data-environment={entry.environmentId}>
          <h3>{entry.label}</h3>
          {entry.kinds.map((kind) => (
            <div key={kind}>
              <span>{hostPressureTitle(kind, entry.label)}</span>
              <p>{hostPressureExplanation(kind, entry.pressure, props.formatBytes)}</p>
            </div>
          ))}
          {entry.pressure.heaviestAgents.map((agent, index) => {
            const rankedBy = hostPressureRanking(entry.pressure);
            return (
              <div key={agent.threadId ?? `${agent.agent}:${index}`}>
                <span>{agent.agent}</span>
                <span>{hostPressureAgentUsage(agent, rankedBy, props.formatBytes)}</span>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

export interface HostPressureThreadNoteProps {
  readonly threadId: string;
  readonly pressure: HostPressure | undefined;
  /** The environment's connection phase; only a connected machine warns. */
  readonly connected: boolean;
  readonly formatBytes: (bytes: number) => string;
}

/**
 * The note shown for a thread whose agent is among the heaviest while the
 * machine's pressure warns about it.
 */
export function HostPressureThreadNote(props: HostPressureThreadNoteProps) {
  if (props.pressure === undefined || !props.connected) return null;
  const agent: HostPressureAgent | null = hostPressureCulprit(props.pressure, props.threadId);
  if (agent === null) return null;
  const rankedBy = hostPressureRanking(props.pressure);
  const usage = hostPressureAgentUsage(agent, rankedBy, props.formatBytes);
  const message =
    rankedBy === "memory"
      ? `Using ${usage} while this machine is low on memory. Stopping it helps the rest.`
      : `Using ${usage} while this machine is overloaded. Stopping it helps the rest.`;
  return <div data-testid="host-pressure-thread-note">{message}</div>;
}
