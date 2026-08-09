import { useLiveQuery } from "dexie-react-hooks";
import { Link } from "react-router-dom";
import { getSettings } from "../../services/settingsService";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Local-only backup nudge, shown when the configured interval has passed. */
export function BackupReminderBanner() {
  const settings = useLiveQuery(() => getSettings(), []);
  if (!settings || settings.backupReminderDays === 0) return null;
  const last = settings.lastBackupAt ? Date.parse(settings.lastBackupAt) : 0;
  const due = Date.now() - last > settings.backupReminderDays * DAY_MS;
  if (!due) return null;
  return (
    <div className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-sm text-amber-300">
      It has been a while since your last backup.
      <Link to="/settings" className="font-medium underline">
        Export workspace
      </Link>
    </div>
  );
}
