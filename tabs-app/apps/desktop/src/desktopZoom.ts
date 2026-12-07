import type { MenuItemConstructorOptions } from "electron";

/** The displayed percentage is relative to the platform's comfortable UI scale. */
export function desktopZoomFactor(platform: NodeJS.Platform, relativeFactor = 1): number {
  const relative = Number.isFinite(relativeFactor)
    ? Math.min(1.5, Math.max(0.75, relativeFactor))
    : 1;
  return relative * (platform === "win32" ? 0.85 : 1);
}

export function desktopZoomMenu(
  platform: NodeJS.Platform,
  dispatch: (action: string) => void,
): MenuItemConstructorOptions[] {
  const modifier = platform === "darwin" ? "Cmd" : "Ctrl";
  // Use the same saved zoom steps and layout events as Settings on every platform.
  return [
    { label: "Reset Zoom", accelerator: `${modifier}+0`, click: () => dispatch("zoom-reset") },
    { label: "Zoom In", accelerator: `${modifier}+=`, click: () => dispatch("zoom-in") },
    {
      label: "Zoom In",
      accelerator: `${modifier}+Plus`,
      visible: false,
      click: () => dispatch("zoom-in"),
    },
    { label: "Zoom Out", accelerator: `${modifier}+-`, click: () => dispatch("zoom-out") },
  ];
}
