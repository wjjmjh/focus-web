import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { useRef } from "react";
import { db } from "../db/database";
import { wipeLocalCache } from "../services/sync";
import { Dialog } from "../shared/components/Dialog";

/**
 * Sign out, optionally removing this device's local cache (S08) — the
 * distinction matters on shared machines. Pending unsynced work is called
 * out explicitly before it can be discarded.
 */
export function SignOutDialog({ onClose }: { onClose: () => void }) {
  const [wipe, setWipe] = useState(false);
  const confirmedOffline = useRef(false);
  const pending = useLiveQuery(() => db._outbox.count(), [], 0);

  const [warning, setWarning] = useState<string>();
  const signOut = async () => {
    // A failed server logout must not masquerade as success: the session
    // would stay usable on this machine.
    const res = await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    if (!res || (!res.ok && res.status !== 401)) {
      setWarning(
        "The server could not be reached to end the session. You can retry, or sign out " +
          "anyway — the session then remains valid server-side until it expires.",
      );
      if (!confirmedOffline.current) {
        confirmedOffline.current = true;
        return;
      }
    }
    if (wipe) {
      try {
        // Stops dispatch first and clears in one server-origin-marked
        // transaction, so the wipe can never queue deletions for the server.
        await wipeLocalCache();
      } catch {
        // A partial wipe still signs out; the rest clears on next wipe.
      }
    }
    try {
      // Clearing the replica marker tells every other tab (via the storage
      // event) that this account is gone, so they reboot too.
      localStorage.removeItem("focus:last-user");
    } catch {
      // Storage unavailable: this tab still reloads.
    }
    location.reload();
  };

  return (
    <Dialog title="Sign out" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-400">
          Your data stays on the server. This device keeps a local cache so signing back in is
          instant.
        </p>
        {warning && (
          <p className="rounded-lg border border-red-400/20 bg-red-400/10 px-3 py-2 text-sm text-red-200">
            {warning} Press Sign out again to proceed.
          </p>
        )}
        {pending > 0 && (
          <p className="rounded-lg border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
            {pending} change(s) on this device have not reached the server yet. They will sync the
            next time this account signs in here{wipe ? " — wiping the cache discards them" : ""}.
          </p>
        )}
        <label className="flex items-start gap-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={wipe}
            onChange={(e) => setWipe(e.target.checked)}
            className="mt-0.5 accent-emerald-500"
          />
          Also remove the cached workspace from this device (recommended on shared computers)
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
          >
            Sign out
          </button>
        </div>
      </div>
    </Dialog>
  );
}
