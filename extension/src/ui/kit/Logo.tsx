import { H_PATH } from "./logoPath";

/** The "h" monogram. Colours come from theme.css (soil tile on light, cream tile on dark). */
export function Logo({ size = 28, label }: { size?: number; label?: string }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" focusable="false" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <rect width="64" height="64" rx="14" fill="var(--logo-tile)" />
      <path d={H_PATH} fill="var(--logo-letter)" />
      <ellipse cx="45" cy="16" rx="4" ry="8" fill="var(--logo-leaf)" transform="rotate(35 45 16)" />
    </svg>
  );
}
