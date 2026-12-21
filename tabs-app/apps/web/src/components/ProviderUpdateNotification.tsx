import { useEffect, useRef, useState } from "react";

import { useSettings, useUpdateSettings } from "../hooks/useSettings";
import {
  observeProviderUpdates,
  providerActivityNotices,
  providerOfferNotice,
  providerOffers,
  providerUpdateNotificationKey,
  type ProviderUpdateNotice,
} from "../providerUpdateNotification";
import { recordNotification } from "../stores/notificationStore";
import { useProviderMaintenanceHosts } from "./settings/ProviderUpdateSettings";
import { toastManager } from "./ui/toast";
import { useUpdateEverythingStore } from "./updateEverythingStore";

type ActiveToasts = Map<
  ProviderUpdateNotice["type"],
  {
    id: ReturnType<typeof toastManager.add>;
    signature: string;
  }
>;

function closeObsolete(active: ActiveToasts, notices: readonly ProviderUpdateNotice[]) {
  for (const [type, toast] of active) {
    if (notices.some((notice) => notice.type === type)) continue;
    // Closing a programmatically withdrawn toast also runs Base UI's onClose.
    active.delete(type);
    toastManager.close(toast.id);
  }
}

export function ProviderUpdateNotification() {
  const [ready, setReady] = useState(false);
  const { primary, visible } = useProviderMaintenanceHosts();
  const reviewing = useUpdateEverythingStore((state) => state.open);
  const target = useUpdateEverythingStore((state) => state.target);
  const dismissed = useSettings((settings) => settings.dismissedProviderUpdateNotificationKeys);
  const { updateSettings } = useUpdateSettings();
  const latestDismissed = useRef(dismissed);
  const reviewed = useRef(new Set<string>());
  const reviewTarget = useRef<typeof target | undefined>(undefined);
  const observations = useRef<ReturnType<typeof observeProviderUpdates>>(new Map());
  const toasts = useRef<ActiveToasts>(new Map());

  useEffect(() => {
    // Base UI subscribes to toastManager in its parent effect, after our initial
    // effect. Wait until then to publish offers from an already-loaded config.
    setReady(true);
    const active = toasts.current;
    return () => closeObsolete(active, []);
  }, []);

  useEffect(() => {
    if (!ready) return;
    latestDismissed.current = dismissed;
    const active = toasts.current;
    const hosts = primary ? [primary, ...visible] : visible;
    const offers = providerOffers(hosts);
    observations.current = observeProviderUpdates(observations.current, hosts, reviewing, target);
    for (const entry of observations.current.values()) {
      if (entry.activityOfferKey) reviewed.current.add(entry.activityOfferKey);
    }
    if (reviewing) {
      // The dialog freezes the selected releases during an install. Only mark
      // the opening snapshot as reviewed, so a later release can still surface.
      if (reviewTarget.current !== target) {
        reviewTarget.current = target;
        for (const item of offers) {
          if (
            !target ||
            (item.environmentId === target.environmentId &&
              item.instanceIds.includes(target.instanceId))
          ) {
            reviewed.current.add(providerUpdateNotificationKey(item));
          }
        }
      }
      closeObsolete(active, []);
      return;
    }
    reviewTarget.current = undefined;
    const notices = providerActivityNotices(observations.current);
    const offer = providerOfferNotice(
      offers,
      dismissed,
      reviewed.current,
      primary?.environment.environmentId,
    );
    if (offer) notices.unshift(offer);
    closeObsolete(active, notices);
    for (const notice of notices) {
      const { type, title, description, keys } = notice;
      const previous = active.get(type);
      const signature = JSON.stringify(notice);
      if (previous?.signature === signature) continue;

      const dismiss = (explicit: boolean) => {
        if (active.get(type) !== current) return;
        active.delete(type);
        if (type === "info") {
          for (const key of keys) reviewed.current.add(key);
          if (explicit) {
            void updateSettings({
              dismissedProviderUpdateNotificationKeys: [
                ...new Set([...latestDismissed.current, ...keys]),
              ],
            });
          }
        } else {
          for (const entry of observations.current.values()) {
            if (keys.includes(entry.owner)) entry.visible = false;
          }
        }
      };
      const options = {
        type,
        title,
        description,
        timeout: 0,
        onClose: () => dismiss(false),
        data: {
          dismissAfterVisibleMs: type === "success" ? 3_000 : 0,
          onClose: () => dismiss(true),
        },
        ...(type === "success"
          ? {}
          : {
              actionProps: {
                children: "Review updates",
                onClick: () => {
                  if (active.get(type) === current)
                    useUpdateEverythingStore.getState().setOpen(true);
                },
              },
            }),
      };
      const current = { id: previous?.id ?? toastManager.add(options), signature };
      active.set(type, current);
      if (previous) {
        toastManager.update(current.id, options);
        // Only add() is instrumented by Tabs. Keep the original history row in sync.
        recordNotification(String(current.id), type, title, description);
      }
    }
  }, [dismissed, primary, ready, reviewing, target, updateSettings, visible]);

  return null;
}
