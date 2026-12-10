import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import ThreadTerminalDrawer, { type ThreadTerminalDrawerProps } from "../ThreadTerminalDrawer";

const MAX_HIDDEN_DRAWERS = 4;

type DrawerEntry = {
  key: string;
  node: HTMLDivElement;
  props: ThreadTerminalDrawerProps;
  visible: boolean;
};

interface DrawerRegistry {
  show: (key: string, slot: HTMLDivElement, props: ThreadTerminalDrawerProps) => void;
  hide: (key: string, node: HTMLDivElement) => void;
  forget: (key: string) => void;
}

const DrawerRegistryContext = createContext<DrawerRegistry | null>(null);

/** Retain recently open thread drawers without keeping their chat trees mounted. */
export function ThreadTerminalDrawerHost({ children }: { children: ReactNode }) {
  const mounted = useRef(new Map<string, DrawerEntry>());
  const [drawers, setDrawers] = useState<DrawerEntry[]>([]);
  const registry = useMemo<DrawerRegistry>(
    () => ({
      show: (key, slot, props) => {
        const node = mounted.current.get(key)?.node ?? document.createElement("div");
        if (node.parentNode !== slot) slot.append(node);
        mounted.current.set(key, { key, node, props, visible: true });
        setDrawers([...mounted.current.values()]);
      },
      hide: (key, slot) => {
        const drawer = mounted.current.get(key);
        if (!drawer || drawer.node.parentNode !== slot) return;
        drawer.node.remove();
        mounted.current.delete(key);
        mounted.current.set(key, { ...drawer, visible: false });
        const hidden = [...mounted.current.values()].filter((item) => !item.visible);
        for (const entry of hidden.slice(0, Math.max(0, hidden.length - MAX_HIDDEN_DRAWERS))) {
          mounted.current.delete(entry.key);
        }
        setDrawers([...mounted.current.values()]);
      },
      forget: (key) => {
        if (mounted.current.delete(key)) setDrawers([...mounted.current.values()]);
      },
    }),
    [],
  );
  return (
    <DrawerRegistryContext.Provider value={registry}>
      {children}
      {drawers.map(({ key, node, props, visible }) =>
        createPortal(<ThreadTerminalDrawer {...props} visible={visible} />, node, key),
      )}
    </DrawerRegistryContext.Provider>
  );
}

export function RetainedThreadTerminalDrawer({
  open,
  onActivate,
  ...props
}: ThreadTerminalDrawerProps & { open: boolean; onActivate?: (() => void) | undefined }) {
  const registry = useContext(DrawerRegistryContext);
  const slot = useRef<HTMLDivElement>(null);
  const key = JSON.stringify([props.environmentId ?? null, props.threadId]);
  useLayoutEffect(() => {
    const host = slot.current;
    if (!registry || !open || !host) return;
    return () => registry.hide(key, host);
  }, [key, open, registry]);
  useLayoutEffect(() => {
    const host = slot.current;
    if (!host || !onActivate) return;
    host.addEventListener("pointerdown", onActivate, true);
    host.addEventListener("focusin", onActivate, true);
    return () => {
      host.removeEventListener("pointerdown", onActivate, true);
      host.removeEventListener("focusin", onActivate, true);
    };
  }, [onActivate, open]);
  useLayoutEffect(() => {
    if (!registry) return;
    if (!open) {
      registry.forget(key);
      return;
    }
    const host = slot.current;
    if (!host) return;
    registry.show(key, host, props);
  });
  if (!open) return null;
  return registry ? (
    <div ref={slot} className="min-w-0 shrink-0" />
  ) : (
    <ThreadTerminalDrawer {...props} />
  );
}
