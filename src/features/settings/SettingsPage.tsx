import { useLiveQuery } from "dexie-react-hooks";
import { useRef, useState } from "react";
import { db } from "../../db/database";
import { formatBytes, storageSpace } from "../../services/attachmentService";
import {
  exportFileName,
  exportWorkspace,
  restoreWorkspace,
  validateWorkspaceArchive,
  type ImportPreview,
} from "../../services/backupService";
import { getSettings, updateSettings } from "../../services/settingsService";
import { getCurrentUser } from "../../services/sync";
import { ConfirmDialog } from "../../shared/components/Dialog";
import { formatTimestamp, nowIso } from "../../shared/utils/time";
import { reportError } from "../../store/uiStore";

export function SettingsPage() {
  const settings = useLiveQuery(() => getSettings(), []);
  const space = useLiveQuery(async () => {
    const [attachments, estimate] = await Promise.all([db.attachments.toArray(), storageSpace()]);
    const attachmentBytes = attachments.reduce((n, a) => n + a.size, 0);
    return { attachmentBytes, estimate };
  }, []);

  const [importing, setImporting] = useState<ImportPreview>();
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setBusy(true);
    try {
      const blob = await exportWorkspace();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName();
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      await updateSettings({ lastBackupAt: nowIso() });
    } catch (err) {
      reportError(err, "The workspace could not be exported.");
    } finally {
      setBusy(false);
    }
  };

  const pickImport = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setBusy(true);
    try {
      setImporting(await validateWorkspaceArchive(file));
    } catch (err) {
      reportError(err, "This file is not a valid workspace backup.");
    } finally {
      setBusy(false);
    }
  };

  const confirmImport = async () => {
    const preview = importing;
    setImporting(undefined);
    if (!preview) return;
    setBusy(true);
    try {
      await restoreWorkspace(preview);
    } catch (err) {
      reportError(err, "The workspace could not be imported. Your existing data may be incomplete - restore from a backup if anything looks wrong.");
    } finally {
      setBusy(false);
    }
  };

  if (!settings) return null;

  return (
    <div className="mx-auto max-w-2xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-zinc-100">Settings</h1>

      <Section title="Privacy & storage">
        <p className="text-sm text-zinc-400">
          Your data is stored on your Focus server (your own account, synced across your
          devices) and cached on this device for speed. Attachments live on the server;
          the browser storage shown below is only the local cache. No telemetry is sent
          anywhere else.
        </p>
      </Section>

      <Section title="Completion celebrations">
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={settings.celebrationsEnabled}
            onChange={(e) =>
              void updateSettings({ celebrationsEnabled: e.target.checked }).catch((err) =>
                reportError(err, "The setting could not be saved."),
              )
            }
          />
          Show a confetti celebration when a task is completed
        </label>
      </Section>

      <Section title="Data">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void doExport()}
            disabled={busy}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
          >
            Export workspace
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={busy}
            className="rounded-lg border border-edge px-3 py-1.5 text-sm font-medium text-zinc-300 hover:bg-white/5 disabled:opacity-50"
          >
            Import workspace
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".zip,application/zip"
            onChange={(e) => void pickImport(e.target.files)}
            className="hidden"
            aria-label="Import workspace file"
          />
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          {settings.lastBackupAt
            ? `Last export: ${formatTimestamp(settings.lastBackupAt)}`
            : "No export has been made yet."}
        </p>
        <label className="mt-4 block text-sm text-zinc-300">
          <span className="mb-1 block font-medium">Remind me to back up</span>
          <select
            value={settings.backupReminderDays}
            onChange={(e) =>
              void updateSettings({
                backupReminderDays: Number(e.target.value) as 0 | 7 | 30 | 90,
              }).catch((err) => reportError(err, "The setting could not be saved."))
            }
            className="rounded-lg border border-edge px-2 py-1.5 text-sm"
          >
            <option value={0}>Never</option>
            <option value={7}>Every 7 days</option>
            <option value={30}>Every 30 days</option>
            <option value={90}>Every 90 days</option>
          </select>
        </label>
      </Section>

      <RecoverySection />

      <Section title="Local storage">
        {space ? (
          <dl className="space-y-1 text-sm text-zinc-300">
            <Row label="Attachments" value={formatBytes(space.attachmentBytes)} />
            {space.estimate.usageBytes !== undefined && (
              <Row label="Total used" value={formatBytes(space.estimate.usageBytes)} />
            )}
            {space.estimate.availableBytes !== undefined && (
              <Row label="Available" value={formatBytes(space.estimate.availableBytes)} />
            )}
          </dl>
        ) : (
          <p className="text-sm text-zinc-500">Storage information is not available.</p>
        )}
      </Section>

      {importing && (
        <ConfirmDialog
          title="Import workspace?"
          body={
            <div className="space-y-1">
              <p>Projects: {importing.summary.projects}</p>
              <p>Tasks: {importing.summary.tasks}</p>
              <p>Attachments: {importing.summary.attachments}</p>
              <p>Focus sessions: {importing.summary.focusSessions}</p>
              <p className="pt-2 font-medium text-zinc-200">
                This will replace your current workspace.
              </p>
            </div>
          }
          confirmLabel="Import"
          destructive
          onConfirm={() => void confirmImport()}
          onCancel={() => setImporting(undefined)}
        />
      )}
    </div>
  );
}

/**
 * The quiet paper trail of autonomous sync recovery. Normally absent: the
 * section renders only when the engine has resolved trouble on its own
 * (changes the server refused, or work replayed after a workspace
 * restore), so the user can download the payloads or clear the trail -
 * but is never required to.
 */
function RecoverySection() {
  const user = getCurrentUser();
  const entries = useLiveQuery(
    () => db._recovery.where("userId").equals(user?.id ?? "").reverse().sortBy("at"),
    [user?.id],
    [],
  );
  if (entries.length === 0) return null;
  const label = (e: (typeof entries)[number]) => {
    const n = e.changes.length;
    return e.kind === "refused"
      ? `${n} change${n === 1 ? "" : "s"} the server refused (kept here)`
      : `${n} change${n === 1 ? "" : "s"} replayed after a workspace restore`;
  };
  const download = (e: (typeof entries)[number]) => {
    const blob = new Blob([JSON.stringify(e, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `focus-sync-recovery-${e.at.slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  return (
    <Section title="Sync recovery">
      <p className="mb-2 text-sm text-zinc-500">
        Sync handled these events automatically; nothing needs your attention. The payloads
        are kept here in case you ever want them.
      </p>
      <ul className="space-y-1.5">
        {entries.map((e) => (
          <li key={e.id} className="flex items-center gap-3 text-sm text-zinc-300">
            <span className="truncate">
              {formatTimestamp(e.at)} · {label(e)}
            </span>
            <button
              type="button"
              onClick={() => download(e)}
              className="ml-auto shrink-0 text-zinc-400 hover:underline"
            >
              Download
            </button>
            <button
              type="button"
              onClick={() => void db._recovery.delete(e.id!)}
              className="shrink-0 text-zinc-500 hover:text-red-400 hover:underline"
            >
              Clear
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-400">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
