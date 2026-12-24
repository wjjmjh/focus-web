import { useLiveQuery } from "dexie-react-hooks";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { db } from "../../db/database";
import { recurrenceLabel } from "../../services/recurrence";
import { nextOccurrenceDue } from "../../services/seriesModel";
import { deleteSeries, reanchorSeries } from "../../services/seriesService";
import { Dialog } from "../../shared/components/Dialog";
import { DateTimePicker } from "../../shared/components/DueDatePicker";
import { RecurrencePicker } from "../../shared/components/RecurrencePicker";
import { reportError } from "../../store/uiStore";
import { SeriesPauseControl } from "../tasks/SeriesPauseControl";
import { applySeriesRule } from "../tasks/seriesActions";

/**
 * The series as its own small object: schedule, next date, and series
 * deletion - only things that are series-level by nature, so there is no
 * overlap with the task panel's edit-scope control. Content lives on real
 * occurrences; this dialog (opened from a ghost card) never edits any.
 */
export function SeriesDialog({
  templateId,
  onClose,
}: {
  templateId: string;
  onClose: () => void;
}) {
  // Wrapped so "still loading" and "row is gone" are distinguishable.
  const row = useLiveQuery(
    async () => ({ template: await db.tasks.get(templateId) }),
    [templateId],
  );
  const template = row?.template;
  const count = useLiveQuery(
    () => db.tasks.filter((t) => t.recurringSourceId === templateId).count(),
    [templateId],
  );
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // The dialog follows the live series: stopping or deleting it (here or on
  // another device) closes the dialog.
  const over =
    row !== undefined &&
    (template === undefined ||
      template.recurrence === undefined ||
      template.archivedAt !== undefined);
  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);

  if (!template || !template.recurrence) return null;
  const tally =
    count === 1 ? "its 1 occurrence" : `all ${count ?? 0} of its occurrences`;

  return (
    <Dialog title="Series" onClose={onClose}>
      <p className="truncate text-sm font-medium text-zinc-200">{template.title}</p>
      <p className="mt-0.5 text-xs text-zinc-500">
        {recurrenceLabel(template.recurrence)}
        {(count ?? 0) > 0 &&
          ` · ${count === 1 ? "1 occurrence" : `${count} occurrences`} so far`}
      </p>

      <div className="mt-4 space-y-4">
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Schedule
          </p>
          <RecurrencePicker
            value={template.recurrence}
            onChange={(rule) => {
              applySeriesRule(template, rule);
              if (!rule) onClose();
            }}
          />
          <p className="mt-1 text-xs text-zinc-500">
            "None" stops the series; existing occurrences stay as normal tasks.
          </p>
        </div>

        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Next occurrence
          </p>
          <DateTimePicker
            value={nextOccurrenceDue(template)}
            onChange={(next) => {
              if (!next) return;
              void reanchorSeries(template.id, next, false).catch((err) =>
                reportError(err, "The schedule could not be moved."),
              );
            }}
            allowAllDay
            placeholder="Set next date"
            ariaLabel="Next occurrence date"
          />
          <p className="mt-1 text-xs text-zinc-500">
            Picking a date moves the whole schedule to start there.
          </p>
        </div>

        <SeriesPauseControl template={template} />

        <div className="border-t border-edge-soft pt-3">
          {confirmingDelete ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm text-red-300">
                Permanently delete the series and {tally}?
              </p>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded-lg px-2.5 py-1.5 text-sm text-zinc-400 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  void deleteSeries(template.id).catch((err) =>
                    reportError(err, "The series could not be deleted."),
                  );
                }}
                className="rounded-lg bg-red-500 px-2.5 py-1.5 text-sm font-medium text-white hover:bg-red-400"
              >
                Delete
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-red-400 hover:bg-red-500/10"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              Delete series
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
