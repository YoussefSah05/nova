//! Pure helpers for the launch screen (kept apart from components for fast refresh).

export function greeting(hour: number = new Date().getHours()): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export function initialsOf(name: string): string {
  return name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** Keep initials readable over saved avatar colors, including older bright swatches. */
export function avatarInk(color: string): string {
  const hex = color.replace(/^#/, "");
  if (!/^[a-f\d]{6}$/i.test(hex)) return "var(--color-foreground)";
  const channels = [0, 2, 4].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const light = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return (light + 0.05) / 0.053 > 0.93 / (light + 0.05)
    ? "var(--color-background)"
    : "var(--color-foreground)";
}
