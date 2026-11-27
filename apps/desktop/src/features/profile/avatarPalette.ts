//! Profile avatar colours, shared by profile creation and Settings.

export interface AvatarColour {
  value: string;
  name: string;
}

export const AVATAR_PALETTE: AvatarColour[] = [
  { value: "#b7792b", name: "Amber" },
  { value: "#956347", name: "Copper" },
  { value: "#676e51", name: "Olive" },
  { value: "#376f73", name: "Teal" },
  { value: "#4e648b", name: "Slate blue" },
  { value: "#7f5c82", name: "Plum" },
  { value: "#9e5361", name: "Rose" },
  { value: "#746e66", name: "Stone" },
];

/// The palette, led by the profile's own colour when it predates the palette.
export function avatarChoices(current: string | null | undefined): AvatarColour[] {
  return current && !AVATAR_PALETTE.some((item) => item.value === current)
    ? [{ value: current, name: "Current colour" }, ...AVATAR_PALETTE]
    : AVATAR_PALETTE;
}
