/**
 * The one and only Lead Finder brand mark.
 * Uses client/public/favicon.svg so the sidebar, login screen, browser tab,
 * PWA/app icon and generated favicons all share the same artwork.
 */
export default function BrandMark({
  size = 32,
  className = "",
  alt = "Lead Finder",
}: {
  size?: number;
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src="/favicon.svg"
      width={size}
      height={size}
      alt={alt}
      draggable={false}
      className={`shrink-0 select-none ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
