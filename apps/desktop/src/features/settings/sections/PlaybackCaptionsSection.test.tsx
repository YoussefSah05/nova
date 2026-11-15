import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_CAPTION_STYLE, DEFAULT_PROFILE_SETTINGS } from "@/types";
import { PlaybackCaptionsSection } from "./PlaybackCaptionsSection";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("defaults preview generation off, explains the connection, and persists explicit opt-in", async () => {
  let saved = { ...DEFAULT_PROFILE_SETTINGS };
  invoke.mockImplementation(async (command: string, args?: { settings: typeof saved }) => {
    if (command === "get_profile_settings") return saved;
    if (command === "get_caption_style") return DEFAULT_CAPTION_STYLE;
    if (command === "set_profile_settings" && args) saved = args.settings;
  });
  render(<PlaybackCaptionsSection profileId="preview-policy" />);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("get_profile_settings", { profileId: "preview-policy" })
  );
  await act(async () => undefined);
  const toggle = screen.getByRole("switch", { name: "Generate seek previews" });
  expect(toggle).not.toBeChecked();
  expect(screen.getByText(/extra connection to your provider/)).toBeInTheDocument();
  fireEvent.click(toggle);
  await waitFor(() => expect(saved.generateSeekPreviews).toBe(true));
  expect(saved.autoplayNext).toBe(DEFAULT_PROFILE_SETTINGS.autoplayNext);
});
