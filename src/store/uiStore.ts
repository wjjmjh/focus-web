import { create } from "zustand";
import type { Difficulty, Priority } from "../shared/types";

interface UiState {
  selectedTaskId?: string;
  openTask: (id: string) => void;
  closeTask: () => void;

  /** Bumped on every user-driven completion; Confetti listens to it. */
  celebrationNonce: number;
  celebrationStrength: "normal" | "strong";
  celebrate: (priority: Priority, difficulty?: Difficulty) => void;

  errorMessage?: string;
  showError: (message: string) => void;
  clearError: () => void;

  /** Transient action notice with optional undo (U07). */
  notice?: { message: string; actionLabel?: string; onAction?: () => void };
  showNotice: (notice: { message: string; actionLabel?: string; onAction?: () => void }) => void;
  clearNotice: () => void;
}

/** Set on drag end so the trailing click event doesn't open the task panel. */
export let lastDragEndedAt = 0;
export function markDragEnded(): void {
  lastDragEndedAt = Date.now();
}

export const useUiStore = create<UiState>((set) => ({
  selectedTaskId: undefined,
  openTask: (id) => set({ selectedTaskId: id }),
  closeTask: () => set({ selectedTaskId: undefined }),

  celebrationNonce: 0,
  celebrationStrength: "normal",
  celebrate: (priority, difficulty) =>
    set((s) => ({
      celebrationNonce: s.celebrationNonce + 1,
      // A boss kill earns the big burst, whatever its priority.
      celebrationStrength:
        priority === "high" || priority === "critical" || difficulty === "boss"
          ? "strong"
          : "normal",
    })),

  errorMessage: undefined,
  showError: (message) => set({ errorMessage: message }),
  clearError: () => set({ errorMessage: undefined }),

  notice: undefined,
  showNotice: (notice) => set({ notice }),
  clearNotice: () => set({ notice: undefined }),
}));

export function reportError(err: unknown, fallback: string): void {
  const message = err instanceof Error && err.message ? err.message : fallback;
  console.error(err);
  useUiStore.getState().showError(message);
}
