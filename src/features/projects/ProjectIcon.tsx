import { isIconImage } from "./projectIcon";

/**
 * Inline icon for a project name: an emoji as text, an image as a small
 * rounded square. Both kinds render inside the same fixed-size box so
 * names line up identically whichever kind a project uses. Decorative -
 * the project name beside it is the label.
 */
export function ProjectIcon({
  icon,
  className = "h-4 w-4",
}: {
  icon?: string;
  className?: string;
}) {
  if (!icon) return null;
  return (
    <span
      aria-hidden
      className={`mr-1.5 inline-flex shrink-0 items-center justify-center align-[-0.185em] ${className}`}
    >
      {isIconImage(icon) ? (
        <img
          src={icon}
          alt=""
          draggable={false}
          className="h-full w-full rounded object-cover"
        />
      ) : (
        <span className="leading-none">{icon}</span>
      )}
    </span>
  );
}
