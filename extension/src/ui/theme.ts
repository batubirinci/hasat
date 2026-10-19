export type ThemeSetting = "system" | "light" | "dark";

/** The data-theme value for a stored setting; null = follow prefers-color-scheme (theme.css's media query). */
export const themeAttr = (setting: unknown): "light" | "dark" | null => (setting === "light" || setting === "dark" ? setting : null);

export function applyTheme(setting: unknown, root: HTMLElement = document.documentElement): void {
  const a = themeAttr(setting);
  if (a) root.dataset.theme = a;
  else delete root.dataset.theme;
}

/** Applies chrome.storage.local `theme` now and whenever Settings changes it (every open extension page follows). */
export async function initTheme(): Promise<void> {
  const { theme } = await chrome.storage.local.get("theme");
  applyTheme(theme);
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.theme) applyTheme(c.theme.newValue);
  });
}
