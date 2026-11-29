import type { DatabaseStorageStatus } from "@tabs/contracts";
import { useEffect, useState } from "react";
import { ensureNativeApi } from "~/nativeApi";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { SettingsSection } from "./SettingsLayout";
import { maintenanceBytes } from "./WorkspaceMaintenanceView";
import "./source-control-settings.css";

export function DatabaseStorageSettings() {
  const maintenance = ensureNativeApi().maintenance;
  const [status, setStatus] = useState<DatabaseStorageStatus | null>();
  const [streamRevision, refresh] = useState(0);
  const [reclaiming, setReclaiming] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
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
          <table className="sc-size-table">
            <tbody>
              <tr>
                <th scope="row">Database size</th>
                <td>{maintenanceBytes(status.databaseBytes)}</td>
              </tr>
              <tr>
                <th scope="row">
                  Unused database space
                  <span className="sc-size-caption">Free pages that can be returned to disk.</span>
                </th>
                <td>{maintenanceBytes(status.reclaimableBytes)}</td>
              </tr>
            </tbody>
          </table>
          {status.canReclaim ? (
            <div className="flex items-center justify-between gap-3 border-t border-border/60 px-5 py-3">
              <p className="sc-meta">Returns unused database pages to disk in batches.</p>
              <Button
                size="sm"
                disabled={reclaiming || status.reclaimableBytes === 0}
                onClick={() => setConfirmOpen(true)}
              >
                {reclaiming ? "Reclaiming…" : "Reclaim database space"}
              </Button>
            </div>
          ) : (
            !status.incrementalVacuumEnabled &&
            status.reclaimableBytes > 0 && (
              <p className="sc-status">
                This database requires offline maintenance to reclaim space.
              </p>
            )
          )}
        </>
      ) : (
        <p className="sc-status" role="status">
          {status === undefined
            ? "Measuring database storage…"
            : "Database storage measurements are unavailable."}
        </p>
      )}
      <p className={announcement ? "sc-status" : "sr-only"} role="status">
        {announcement}
      </p>
      {result?.failed && (
        <p className="sc-status" data-tone="error" role="alert">
          {result.message}
        </p>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Reclaim database space?</AlertDialogTitle>
            <AlertDialogDescription>
              {status
                ? `About ${maintenanceBytes(status.reclaimableBytes)} of unused space will be returned to disk. Your threads and settings are not changed.`
                : "Unused space will be returned to disk."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button
              onClick={() => {
                setConfirmOpen(false);
                void reclaim();
              }}
            >
              Reclaim space
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
