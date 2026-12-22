// Alba's colour follows the day: the "glass" of the bar, dock, panels and window title bars takes
// a different tint at dawn, in the morning, during the day, in the afternoon and at night.
// The same table lives in shell/alba_shell/window_theme.py (for labwc's title bars).
import type { Settings } from "./api";

export type Phase = "dawn" | "morning" | "day" | "afternoon" | "night";

type Tone = { glass: string; border: string; glow: string };

export const PHASES: Record<Phase, { accent: string; light: Tone; dark: Tone }> = {
  dawn: {
    accent: "#7a6ff0",
    light: { glass: "#ebeaf5", border: "#d9d6ec", glow: "#9d8cf2" },
    dark: { glass: "#1b1a2e", border: "#2c2a48", glow: "#8f82f5" },
  },
  morning: {
    accent: "#e0662f",
    light: { glass: "#f7eee8", border: "#ecdccf", glow: "#f39a62" },
    dark: { glass: "#241d22", border: "#3a2e33", glow: "#f08a55" },
  },
  day: {
    accent: "#2f7fe0",
    light: { glass: "#eef2f8", border: "#d8dfeb", glow: "#6fb2f2" },
    dark: { glass: "#1d2033", border: "#2d3250", glow: "#5ea5ee" },
  },
  afternoon: {
    accent: "#d9822b",
    light: { glass: "#f6ece0", border: "#eadac6", glow: "#f2b257" },
    dark: { glass: "#251f1d", border: "#3b312b", glow: "#eba54c" },
  },
  night: {
    accent: "#5b6ee1",
    light: { glass: "#e7eaf4", border: "#d3d8ea", glow: "#7d8ff0" },
    dark: { glass: "#171a2f", border: "#272c4c", glow: "#7385f0" },
  },
};

const NEUTRAL = { light: PHASES.day.light, dark: PHASES.day.dark };

export function phaseOfDay(d: Date): Phase {
  const h = d.getHours();
  if (h < 5) return "dawn";
  if (h < 10) return "morning";
  if (h < 16) return "day";
  if (h < 19) return "afternoon";
  return "night";
}

/** The interface's colour variables for the time of day and the user's choices. */
export function daylightColors(settings: Settings, now: Date): React.CSSProperties {
  const phase = phaseOfDay(now);
  const tones = settings.daylight_glass === false ? NEUTRAL : PHASES[phase];
  const tone = settings.theme === "dark" ? tones.dark : tones.light;
  return {
    "--accent": settings.accent_auto ? PHASES[phase].accent : settings.accent,
    "--frost": tone.glass,
    "--frost-border": tone.border,
    "--horizon": tone.glow,
  } as React.CSSProperties;
}
