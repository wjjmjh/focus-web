import { isIconImage } from "./projectIcon";

/**
 * Inline icon for a project name. An emoji is text: it stays on the text
 * baseline, where it aligns with the name by design of fonts. An image is
 * sized and vertically tuned to an emoji's visual box. Both sit in the
 * same fixed-width slot (em-based, so every font size works) so project
 * names start at identical offsets whichever kind a project uses.
 * Decorative - the project name beside it is the label.
 *
 * `className` switches to standalone mode for non-text contexts (previews
 * in flex rows): the image is rendered bare at the given size.
 */
export function ProjectIcon({
  icon,
  className,
}: {
  icon?: string;
  className?: string;
}) {
  if (!icon) return null;
  if (isIconImage(icon) && className) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden
        draggable={false}
        className={`shrink-0 rounded object-cover ${className}`}
      />
    );
  }
  return (
    <span aria-hidden className="mr-1 inline-block w-[1.4em] text-center">
      {isIconImage(icon) ? (
        <img
          src={icon}
          alt=""
          draggable={false}
          className="inline-block h-[1.15em] w-[1.15em] rounded object-cover align-[-0.21em]"
        />
      ) : (
        icon
      )}
    </span>
  );
}
