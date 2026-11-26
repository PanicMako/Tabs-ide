import type { DatabaseStorageStatus } from "@tabs/contracts";
import { useEffect, useState } from "react";
import { ensureNativeApi } from "~/nativeApi";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { maintenanceBytes } from "./WorkspaceMaintenanceView";

export function DatabaseStorageSettings() {
  const maintenance = ensureNativeApi().maintenance;
  const [status, setStatus] = useState<DatabaseStorageStatus | null>();
  const [streamRevision, refresh] = useState(0);
  const [reclaiming, setReclaiming] = useState(false);
  const [result, setResult] = useState<{ message: string; failed: boolean }>();

  useEffect(() => {
    if (!maintenance) return;
    return maintenance.subscribeDatabaseStorage(setStatus, () => setStatus(null));
  }, [maintenance, streamRevision]);

  const reclaim = async () => {
    if (!maintenance || !status?.canReclaim) return;
    setReclaiming(true);
    setResult(undefined);
    try {
      await maintenance.reclaimDatabaseSpace();
      refresh((revision) => revision + 1);
      setResult({ message: "Database reclaim finished.", failed: false });
    } catch (error) {
      setResult({
        message: error instanceof Error ? error.message : "Could not reclaim database space.",
        failed: true,
      });
    } finally {
      setReclaiming(false);
    }
  };

  if (!maintenance) return null;
  const announcement = reclaiming
    ? "Reclaiming unused database space…"
    : result?.failed
      ? undefined
      : result?.message;
  return (
    <SettingsSection
      title="Database storage"
      description="Storage used by the Tabs server database."
    >
      {status ? (
        <>
          <dl className="wm-storage-summary wm-database-summary">
            <div>
              <dt>Database size</dt>
              <dd>{maintenanceBytes(status.databaseBytes)}</dd>
            </div>
            <div>
              <dt>Unused database space</dt>
              <dd>{maintenanceBytes(status.reclaimableBytes)}</dd>
            </div>
          </dl>
          {status.canReclaim ? (
            <SettingsRow
              title="Reclaim database space"
              description="Return unused database pages to disk in batches."
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reclaiming || status.reclaimableBytes === 0}
                  onClick={() => void reclaim()}
                >
                  {reclaiming ? "Reclaiming…" : "Reclaim database space"}
                </Button>
              }
            />
          ) : (
            !status.incrementalVacuumEnabled &&
            status.reclaimableBytes > 0 && (
              <p className="wm-empty">
                This database requires offline maintenance to reclaim space.
              </p>
            )
          )}
        </>
      ) : (
        <p className="wm-empty" role="status">
          {status === undefined
            ? "Measuring database storage…"
            : "Database storage measurements are unavailable."}
        </p>
      )}
      <p className={announcement ? "wm-empty" : "sr-only"} role="status">
        {announcement}
      </p>
      {result?.failed && (
        <p className="wm-warning" role="alert">
          {result.message}
        </p>
      )}
    </SettingsSection>
  );
}
