import type { Difficulty } from "../types";
import { DIFFICULTIES, DIFFICULTY_META } from "../difficulty";
import { DinoSprite } from "./DinoSprite";

/**
 * Difficulty as a row of dinos to size up: unchosen ones wait in grayscale,
 * the chosen one stands in full color. Clicking the current dino unsets it,
 * and the caption says what you are up against.
 */
export function DifficultyPicker({
  value,
  onChange,
}: {
  value?: Difficulty;
  onChange: (next: Difficulty | undefined) => void;
}) {
  return (
    <div>
      <div className="flex items-end gap-1">
        {DIFFICULTIES.map((d) => {
          const meta = DIFFICULTY_META[d];
          const selected = value === d;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onChange(selected ? undefined : d)}
              aria-pressed={selected}
              aria-label={`${meta.label}: ${meta.name}`}
              title={`${meta.label} · ${meta.name} - ${meta.quip}`}
              // The selection ring wears the tier's own color, so the
              // green-to-violet threat ramp carries through the chrome too.
              style={selected ? { boxShadow: `0 0 0 1px ${meta.colors.B}` } : undefined}
              className={`rounded-lg p-1.5 transition-all hover:scale-110 ${
                selected
                  ? "bg-white/10"
                  : "opacity-40 grayscale hover:opacity-100 hover:grayscale-0"
              }`}
            >
              <DinoSprite difficulty={d} size={30} />
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-zinc-500">
        {value
          ? `${DIFFICULTY_META[value].name} - ${DIFFICULTY_META[value].quip}`
          : "How tough a dino is this task?"}
      </p>
    </div>
  );
}
