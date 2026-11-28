import type { StandaloneServerReleaseTrack, StandaloneServerReleaseTracks } from "@tabs/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import {
  connectedEnvironmentApi,
  environmentConfig,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";

type UpdateAttempt = {
  readonly targetVersion: string;
  readonly stage: "downloading" | "installing" | "restarting" | "unconfirmed";
};

export function StandaloneReleaseTracks({
  environmentId,
  label,
}: {
  readonly environmentId: string;
  readonly label: string;
}) {
  const t = useT();
  const config = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => environmentConfig(environmentId),
    () => null,
  );
  const api = connectedEnvironmentApi(environmentId)?.server;
  const environment = config?.environment;
  const supported =
    environment?.environmentId === environmentId &&
    environment.capabilities.serverSelfUpdate === "boot-service" &&
    environment.capabilities.standaloneServerReleaseTracks === true &&
    !!api?.listStandaloneReleaseTracks &&
    !!api.updateStandaloneServer;
  const installedVersion = environment?.serverVersion;
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [tracks, setTracks] = useState<StandaloneServerReleaseTracks>();
  const [lookupError, setLookupError] = useState<string | null>();
  const [attempt, setAttempt] = useState<UpdateAttempt>();
  const [updateError, setUpdateError] = useState<string>();
  const [selected, setSelected] = useState<StandaloneServerReleaseTrack>();
  const installInFlight = useRef(false);
  const backButton = useRef<HTMLButtonElement>(null);
  const trackList = useRef<HTMLUListElement>(null);
  const selectedChannel = useRef<StandaloneServerReleaseTrack["channel"] | undefined>(undefined);

  useEffect(() => {
    const read = api?.listStandaloneReleaseTracks;
    if (!open || !supported || !environment || !read) return;
    let current = true;
    setTracks(undefined);
    setLookupError(undefined);
    setSelected(undefined);
    void read(environment.environmentId).then(
      (result) => {
        if (current) setTracks(result);
      },
      (cause: unknown) => {
        if (current) {
          setLookupError(cause instanceof Error ? cause.message : null);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [api, environment, open, refresh, supported]);

  useEffect(() => {
    if (selected) {
      backButton.current?.focus();
    } else if (selectedChannel.current) {
      const channel = selectedChannel.current;
      selectedChannel.current = undefined;
      trackList.current
        ?.querySelector<HTMLButtonElement>(`button[data-track="${channel}"]`)
        ?.focus();
    }
  }, [selected]);

  const isInstalled = attempt !== undefined && installedVersion === attempt.targetVersion;
  const waiting = !isInstalled && attempt?.stage === "restarting";
  useEffect(() => {
    if (!waiting) return;
    const timeout = setTimeout(() => {
      setAttempt((previous) =>
        previous?.stage === "restarting" ? { ...previous, stage: "unconfirmed" } : previous,
      );
    }, 60_000);
    return () => clearTimeout(timeout);
  }, [waiting]);

  if (!supported && !open) return null;

  const trackNames = { stable: t("Stable"), nightly: t("Nightly") };
  const busy = !isInstalled && !!attempt && attempt.stage !== "unconfirmed";
  const runUpdate = async () => {
    const targetVersion = selected?.targetVersion;
    if (
      !targetVersion ||
      targetVersion === installedVersion ||
      !environment ||
      busy ||
      installInFlight.current
    )
      return;

    const owner = connectedEnvironmentApi(environmentId)?.server;
    if (!supported || !owner?.updateStandaloneServer || owner !== api) {
      setUpdateError(t("The server connection changed. Check for releases again."));
      setSelected(undefined);
      return;
    }

    installInFlight.current = true;
    setSelected(undefined);
    setUpdateError(undefined);
    setAttempt({ targetVersion, stage: "downloading" });
    try {
      await owner.updateStandaloneServer(environment.environmentId, { targetVersion }, (stage) =>
        setAttempt({ targetVersion, stage }),
      );
      setAttempt({ targetVersion, stage: "restarting" });
    } catch (cause: unknown) {
      setAttempt(undefined);
      setUpdateError(cause instanceof Error ? cause.message : t("Could not update the server."));
    } finally {
      installInFlight.current = false;
    }
  };

  const updateStatus = isInstalled
    ? t("Server updated to {version}.", { version: attempt.targetVersion })
    : attempt?.stage === "downloading"
      ? t("Downloading {version}…", { version: attempt.targetVersion })
      : attempt?.stage === "installing"
        ? t("Validating and installing {version}…", { version: attempt.targetVersion })
        : attempt?.stage === "restarting"
          ? t("Waiting for the server to restart.")
          : attempt?.stage === "unconfirmed"
            ? t(
                "The server has not reported the new version yet. Check the connection before retrying.",
              )
            : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setSelected(undefined);
          selectedChannel.current = undefined;
        }
        setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="xs"
            variant="outline"
            className="mt-2"
            aria-label={t("Server release tracks for {environment}", { environment: label })}
          />
        }
      >
        {t("Server release tracks")}
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {t("Server release tracks for {environment}", { environment: label })}
          </DialogTitle>
          <DialogDescription>
            {installedVersion
              ? t("Installed server version {version}. Changing releases restarts this server.", {
                  version: installedVersion,
                })
              : t("Connect to this environment to check its releases.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          {busy || updateStatus ? (
            <p className="text-sm text-muted-foreground" role="status">
              {updateStatus}
            </p>
          ) : null}
          {updateError ? (
            <p className="text-sm text-destructive" role="alert">
              {updateError}
            </p>
          ) : null}
          {!supported ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("The standalone server connection is unavailable.")}
            </p>
          ) : lookupError !== undefined ? (
            <p className="text-sm text-destructive" role="alert">
              {lookupError ?? t("Could not check server releases.")}
            </p>
          ) : !tracks ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("Checking for server releases…")}
            </p>
          ) : tracks.every(({ targetVersion }) => !targetVersion) ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("No standalone Tabs server releases are available for this platform.")}
            </p>
          ) : selected?.targetVersion ? (
            <div className="space-y-2">
              <p className="text-sm">
                {t("Install {track} {version} and restart {environment}?", {
                  track: trackNames[selected.channel],
                  version: selected.targetVersion,
                  environment: label,
                })}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("This interrupts active agent turns and terminal sessions.")}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  ref={backButton}
                  variant="outline"
                  size="sm"
                  onClick={() => setSelected(undefined)}
                >
                  {t("Back")}
                </Button>
                <Button type="button" size="sm" onClick={() => void runUpdate()}>
                  {t("Install and restart")}
                </Button>
              </div>
            </div>
          ) : (
            <ul ref={trackList} className="space-y-2">
              {tracks.map((track) => (
                <li
                  key={track.channel}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="text-sm">
                    <div className="font-medium">{trackNames[track.channel]}</div>
                    <div className="text-muted-foreground">
                      {track.targetVersion ?? t("Unavailable")}
                    </div>
                  </div>
                  {track.targetVersion === installedVersion ? (
                    <span className="text-sm text-muted-foreground">{t("Installed")}</span>
                  ) : track.targetVersion ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      aria-label={t("Select {track} {version}", {
                        track: trackNames[track.channel],
                        version: track.targetVersion,
                      })}
                      data-track={track.channel}
                      onClick={() => {
                        selectedChannel.current = track.channel;
                        setSelected(track);
                      }}
                    >
                      {t("Select")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {supported && (tracks || lookupError !== undefined) && !selected && !busy ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRefresh((previous) => previous + 1)}
            >
              {t("Check again")}
            </Button>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
