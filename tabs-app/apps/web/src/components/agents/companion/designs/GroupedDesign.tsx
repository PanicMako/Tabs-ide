import { PlusIcon, XIcon } from "lucide-react";
import { useRef } from "react";
import type { RightPanelTab } from "~/stores/rightPanelStore";
import { cn } from "~/lib/utils";
import {
  launchFromHome,
  useCompanionMotion,
  useSegmentThumb,
  useStaggerIn,
  useSurfaceEnter,
} from "./motion";
import { SurfaceChooser, surfaceFor, surfaceInstanceLabel } from "../SurfaceTabs";
import {
  PanelControls,
  SurfaceBody,
  SurfaceSubTabs,
  activeInstance,
  surfaces,
  useRevealSelectedTab,
  type CompanionDesignProps,
} from "./shared";

const surfacesWithInstanceTabs = new Set<RightPanelTab>([
  "browser",
  "device",
  "sidechat",
  "linked",
]);

/**
 * Open surfaces stay in the header. The launcher provides the full list of tools.
 */
export function GroupedDesign(props: CompanionDesignProps) {
  const active = activeInstance(props);
  const home = props.choosing || !active;
  const browsers = props.instances.filter((item) => item.kind === "browser");
  const devices = props.instances.filter((item) => item.kind === "device");
  const sideChats = props.instances.filter((item) => item.kind === "sidechat");
  const linkedConversations = props.instances.filter((item) => item.kind === "linked");
  const instancesByKind = new Map(props.instances.map((item) => [item.kind, item]));
  const openSurfaces = [...surfaces, surfaceFor("linked")].filter(({ id }) =>
    instancesByKind.has(id),
  );
  const segments = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const homeRef = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const launching = useRef(false);
  const motion = useCompanionMotion();
  const selectedSurface = home ? "home" : active.kind;
  useRevealSelectedTab(segments, selectedSurface, '.cd-segment-item[data-selected="true"]');
  useSegmentThumb(segments, thumb, selectedSurface);
  useSurfaceEnter(body, selectedSurface, selectedSurface === "browser");
  useStaggerIn(homeRef, ".surface-launcher-row", home ? "home" : "away", {
    y: 16,
    stagger: 0.04,
    skipInitial: true,
  });
  const openFromHome = (kind: RightPanelTab) => {
    if (launching.current) return;
    const root = homeRef.current;
    if (!root) return props.onOpen(kind);
    launching.current = true;
    launchFromHome({
      home: root,
      row: root.querySelector<HTMLElement>(`[data-surface="${kind}"]`),
      target:
        segments.current?.querySelector<HTMLElement>(`[data-segment="${kind}"]`) ??
        launcher.current,
      active: motion.active,
      seconds: motion.seconds,
      done: () => {
        launching.current = false;
        props.onOpen(kind);
      },
    });
  };
  return (
    <>
      <header className={cn("cd-grouped-bar", props.dragRegion && "drag-region")}>
        <div
          hidden={openSurfaces.length === 0}
          role="tablist"
          aria-label="Open surfaces"
          ref={segments}
          className="cd-segments"
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
            const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
            const index = tabs.indexOf(document.activeElement as HTMLElement);
            if (index < 0) return;
            event.preventDefault();
            const next =
              tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
            next?.focus();
            next?.click();
          }}
        >
          <span ref={thumb} className="cd-segment-thumb" aria-hidden="true" />
          {openSurfaces.map((surface, index) => {
            const selected = !home && active?.kind === surface.id;
            const closeable = surfacesWithInstanceTabs.has(surface.id)
              ? undefined
              : instancesByKind.get(surface.id);
            const closeSurface = () => {
              if (!closeable) return;
              const fallback = selected
                ? launcher.current
                : (segments.current?.querySelector<HTMLElement>('[aria-selected="true"]') ??
                  launcher.current);
              fallback?.focus({ preventScroll: true });
              props.onCloseInstance(closeable.id);
            };
            return (
              <div
                key={surface.id}
                role="presentation"
                data-segment={surface.id}
                data-selected={selected}
                className="cd-segment-item"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected || (home && index === 0) ? 0 : -1}
                  id={selected ? `surface-tab-${active!.id}` : undefined}
                  className="cd-segment"
                  aria-label={surface.label}
                  title={
                    surface.key ? `${surface.label} · ${surface.key.toUpperCase()}` : surface.label
                  }
                  onClick={() => props.onFocusKind(surface.id)}
                  onKeyDown={(event) => {
                    if (event.key !== "Delete" || !closeable) return;
                    event.preventDefault();
                    closeSurface();
                  }}
                >
                  <surface.Icon aria-hidden="true" size={15} />
                  <span className="cd-segment-label">{surface.label}</span>
                  {!!props.counts[surface.id] && !selected && (
                    <span className="cd-segment-dot" aria-hidden="true" />
                  )}
                </button>
                {closeable && (
                  <button
                    type="button"
                    className="cd-segment-close"
                    aria-label={`Close ${surface.label} tab`}
                    title={`Close ${surface.label} tab`}
                    onClick={closeSurface}
                  >
                    <XIcon aria-hidden="true" size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button
          ref={launcher}
          type="button"
          className="cd-icon aria-pressed:bg-muted"
          aria-label="All surfaces"
          aria-pressed={home}
          aria-controls="companion-surface-body"
          title="Open a surface"
          onClick={() => props.onChooserChange(true)}
        >
          <PlusIcon aria-hidden="true" size={16} />
        </button>
        <PanelControls {...props} />
      </header>
      {!home && active?.kind === "browser" && (
        <SurfaceSubTabs
          attachmentFor={props.attachmentFor}
          label="Browser tabs"
          tabs={browsers.map((item) => {
            const fallback = surfaceInstanceLabel(props.instances, item);
            return {
              id: item.id,
              label: item.title && item.title !== "Browser" ? item.title : fallback,
              title: item.title || fallback,
            };
          })}
          activeId={active.id}
          onSelect={props.onSelectInstance}
          onClose={props.onCloseInstance}
          onNew={() => props.onOpen("browser")}
          newLabel="New browser tab"
        />
      )}
      {!home && active?.kind === "device" && (
        <SurfaceSubTabs
          attachmentFor={props.attachmentFor}
          label="Device tabs"
          tabs={devices.map((item) => {
            const label = surfaceInstanceLabel(props.instances, item);
            return { id: item.id, label, title: label };
          })}
          activeId={active.id}
          onSelect={props.onSelectInstance}
          onClose={props.onCloseInstance}
          onNew={() => props.onOpen("device")}
          newLabel="Open another device"
          onRename={props.onRenameInstance}
        />
      )}
      {!home && active?.kind === "sidechat" && (
        <SurfaceSubTabs
          label="Side chat tabs"
          tabs={sideChats.map((item) => {
            const label = surfaceInstanceLabel(props.instances, item);
            return { id: item.id, label, title: label };
          })}
          activeId={active.id}
          onSelect={props.onSelectInstance}
          onClose={props.onCloseInstance}
          onNew={() => props.onOpen("sidechat")}
          newLabel="Start another side chat"
        />
      )}
      {!home && active?.kind === "linked" && (
        <SurfaceSubTabs
          label="Linked conversation tabs"
          tabs={linkedConversations.map((item) => ({
            id: item.id,
            label: surfaceInstanceLabel(props.instances, item),
          }))}
          activeId={active.id}
          onSelect={props.onSelectInstance}
          onClose={props.onCloseInstance}
        />
      )}
      <SurfaceBody label={active ? surfaceInstanceLabel(props.instances, active) : "Surfaces"}>
        {/* The home is the shipped launcher: playful type, letter shortcuts, one click to open. */}
        <div ref={body} className="cd-surface-stage">
          {home ? (
            <div ref={homeRef} className="cd-home">
              <SurfaceChooser onSelect={openFromHome} disabled={props.disabledSurfaces ?? {}} />
            </div>
          ) : (
            props.body
          )}
        </div>
      </SurfaceBody>
    </>
  );
}
