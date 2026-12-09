/**
 * A cute 8-bit ghost, drawn as pixels on an 11x12 grid. The body inherits
 * currentColor so button states tint it; eyes and mouth are punched out in
 * the column background so they stay "transparent" at any tint.
 */
export function PixelGhost({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 11 12"
      className={className}
      shapeRendering="crispEdges"
      aria-hidden
      focusable="false"
    >
      <g fill="currentColor">
        {/* head and body */}
        <rect x="3" y="0" width="5" height="1" />
        <rect x="2" y="1" width="7" height="1" />
        <rect x="1" y="2" width="9" height="8" />
        {/* skirt teeth */}
        <rect x="1" y="10" width="2" height="2" />
        <rect x="4" y="10" width="3" height="2" />
        <rect x="8" y="10" width="2" height="2" />
      </g>
      <g fill="var(--color-well)">
        {/* eyes */}
        <rect x="3" y="4" width="2" height="2" />
        <rect x="6" y="4" width="2" height="2" />
        {/* little "boo" mouth */}
        <rect x="5" y="7" width="1" height="1" />
      </g>
    </svg>
  );
}
