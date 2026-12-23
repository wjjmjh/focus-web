import { resumeSeries, setSeriesRule, stopSeries } from "../../services/seriesService";
import type { Task, TaskRecurrence } from "../../shared/types";
import { reportError, useUiStore } from "../../store/uiStore";

/**
 * Applies a schedule change from anywhere in the UI. A rule sets the
 * series' schedule (converting a plain task into a series when needed);
 * "none" stops the series, with an undo notice. Shared by the task panel's
 * Repeat field and the ghost card's series dialog, so both doors behave
 * identically.
 */
export function applySeriesRule(task: Task, rule: TaskRecurrence | undefined): void {
  if (rule) {
    void setSeriesRule(task, rule).catch((err) =>
      reportError(err, "The schedule could not be changed."),
    );
    return;
  }
  const templateId = task.recurrence !== undefined ? task.id : task.recurringSourceId;
  if (!templateId) return;
  void stopSeries(templateId)
    .then((removed) => {
      if (!removed) return;
      useUiStore.getState().showNotice({
        message: "Series stopped",
        actionLabel: "Undo",
        onAction: () =>
          void resumeSeries(templateId, removed).catch((err) =>
            reportError(err, "The series could not be restarted."),
          ),
      });
    })
    .catch((err) => reportError(err, "The series could not be stopped."));
}
