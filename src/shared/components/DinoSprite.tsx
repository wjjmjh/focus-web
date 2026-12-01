import { DIFFICULTY_META } from "../difficulty";
import type { Difficulty } from "../types";

/**
 * One pixel dino. `defeated` flips it belly-up and drains the color - the
 * classic sprite death. Sized by width; height follows the sprite's grid.
 */
export function DinoSprite({
  difficulty,
  size = 20,
  defeated = false,
  className = "",
}: {
  difficulty: Difficulty;
  size?: number;
  defeated?: boolean;
  className?: string;
}) {
  const meta = DIFFICULTY_META[difficulty];
  const h = meta.sprite.length;
  const w = meta.sprite[0].length;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width={size}
      height={(size * h) / w}
      shapeRendering="crispEdges"
      aria-hidden
      className={`${defeated ? "rotate-180 opacity-50 grayscale" : ""} ${className}`}
    >
      {meta.sprite.flatMap((row, y) =>
        [...row].map((ch, x) =>
          ch === "." ? null : (
            <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={meta.colors[ch]} />
          ),
        ),
      )}
    </svg>
  );
}
