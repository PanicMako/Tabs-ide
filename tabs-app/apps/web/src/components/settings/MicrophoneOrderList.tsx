import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, XIcon } from "lucide-react";

import { useT } from "../../i18n/I18nProvider";
import { type BrowserMicrophone, updateMicrophoneOrder } from "../../speech/browserMicrophones";
import {
  type MicrophoneEntry,
  forgetMicrophone,
  microphoneEntryKey,
  moveMicrophone,
  preferredMicrophone,
} from "../../speech/microphoneOrder";
import { Button } from "../ui/button";

export function MicrophoneOrderList({
  order,
  devices,
}: {
  order: ReadonlyArray<MicrophoneEntry>;
  devices: ReadonlyArray<BrowserMicrophone>;
}) {
  const t = useT();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const keys = order.map(microphoneEntryKey);
  const selected = microphoneEntryKey(preferredMicrophone(order, devices));
  const devicesKnown = devices.some(({ deviceId }) => deviceId !== "");
  const move = (key: string, by: number) => {
    updateMicrophoneOrder((current) => moveMicrophone(current, key, by));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={({ active, over }) => {
        if (!over || active.id === over.id) return;
        const from = keys.indexOf(String(active.id));
        const to = keys.indexOf(String(over.id));
        if (from >= 0 && to >= 0) move(String(active.id), to - from);
      }}
    >
      <SortableContext items={keys} strategy={verticalListSortingStrategy}>
        <ol
          aria-label={t("Microphones, preferred first")}
          className="my-3 divide-y divide-border/60 rounded-control border border-border/60"
        >
          {order.map((entry, index) => {
            const key = microphoneEntryKey(entry);
            const name =
              entry.kind === "default" ? t("System default") : entry.label || t("Saved microphone");
            const disconnected =
              entry.kind === "device" &&
              devicesKnown &&
              !devices.some(({ deviceId }) => deviceId === entry.deviceId);
            return (
              <MicrophoneRow
                key={key}
                id={key}
                name={name}
                status={key === selected ? t("In use") : disconnected ? t("Not connected") : null}
                first={index === 0}
                last={index === order.length - 1}
                onMove={(by) => move(key, by)}
                onForget={
                  entry.kind === "device"
                    ? () => updateMicrophoneOrder((current) => forgetMicrophone(current, key))
                    : undefined
                }
              />
            );
          })}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function MicrophoneRow({
  id,
  name,
  status,
  first,
  last,
  onMove,
  onForget,
}: {
  id: string;
  name: string;
  status: string | null;
  first: boolean;
  last: boolean;
  onMove: (by: number) => void;
  onForget?: (() => void) | undefined;
}) {
  const t = useT();
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="flex items-center gap-2 bg-background px-2 py-1.5 first:rounded-t-control last:rounded-b-control"
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden="true"
        className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground"
      >
        <GripVerticalIcon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <span className="break-words text-sm">{name}</span>
        {status ? <span className="block text-xs text-muted-foreground">{status}</span> : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={first}
        aria-label={t("Move {name} up", { name })}
        onClick={() => onMove(-1)}
      >
        <ArrowUpIcon aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={last}
        aria-label={t("Move {name} down", { name })}
        onClick={() => onMove(1)}
      >
        <ArrowDownIcon aria-hidden="true" />
      </Button>
      {onForget ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("Forget {name}", { name })}
          onClick={onForget}
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
    </li>
  );
}
