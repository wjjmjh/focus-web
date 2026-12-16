import { isIconImage } from "./projectIcon";

/** Inline icon for a project name: an emoji as text, an image as a small
 * rounded square. Decorative - the project name beside it is the label. */
export function ProjectIcon({
  icon,
  className = "h-4 w-4",
}: {
  icon?: string;
  className?: string;
}) {
  if (!icon) return null;
  if (isIconImage(icon)) {
    // The trailing space mirrors the emoji branch; it collapses in flex
    // containers (the dialog preview) and spaces the img in text runs.
    return (
      <>
        <img
          src={icon}
          alt=""
          aria-hidden
          className={`inline-block shrink-0 rounded object-cover align-text-bottom ${className}`}
        />{" "}
      </>
    );
  }
  return <span aria-hidden>{icon} </span>;
}
