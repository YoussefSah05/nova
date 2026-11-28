import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";

import { DEFAULT_PROFILE_SETTINGS, type ProfileSettings } from "@/types";
import { EnrichmentSection } from "./EnrichmentSection";
import { ConfirmProvider } from "@/components/ConfirmProvider";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
const mockInvoke = vi.mocked(invoke);

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJzZWNyZXQifQ.c2lnbmF0dXJlWXYZ";

/// A fake backend with the real contract: the credential is write-only.
function backend(initial: Partial<ProfileSettings> = {}) {
  let stored: string | null = null;
  let fanartKey: string | null = null;
  let settings: ProfileSettings = { ...DEFAULT_PROFILE_SETTINGS, ...initial };
  mockInvoke.mockImplementation(async (command, args) => {
    const a = args as Record<string, unknown> | undefined;
    switch (command) {
      case "get_enrich_model_status":
        return { installed: true, modelId: "e5" };
      case "get_profile_settings":
        return {
          ...settings,
          tmdbCredentialConfigured: stored !== null,
          tmdbCredentialHint: stored ? stored.slice(-4) : null,
          fanartCredentialConfigured: fanartKey !== null,
          fanartCredentialHint: fanartKey ? fanartKey.slice(-4) : null,
        };
      case "set_profile_settings":
        settings = a?.settings as ProfileSettings;
        return undefined;
      case "set_tmdb_credential":
        stored = (a?.credential as string).trim();
        return undefined;
      case "clear_tmdb_credential":
        stored = null;
        return undefined;
      case "set_fanart_credential":
        fanartKey = (a?.credential as string).trim();
        return undefined;
      case "clear_fanart_credential":
        fanartKey = null;
        return undefined;
      default:
        return undefined;
    }
  });
  return { stored: () => stored, fanart: () => fanartKey };
}

const tmdb = () => within(screen.getByRole("group", { name: "TMDB credential" }));
const fanart = () => within(screen.getByRole("group", { name: "fanart.tv credential" }));

async function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <EnrichmentSection profileId="p1" />
      </ConfirmProvider>
    </QueryClientProvider>
  );
  await screen.findByLabelText("TMDB API Read Access Token");
}

describe("TMDB credential in settings", () => {
  beforeEach(() => mockInvoke.mockReset());

  it("is entered masked, saved write-only, and never shown again", async () => {
    const api = backend();
    await renderSection();
    const input = screen.getByLabelText("TMDB API Read Access Token") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("off");

    fireEvent.change(input, { target: { value: TOKEN } });
    await act(async () => {
      fireEvent.click(tmdb().getByRole("button", { name: "Save" }));
    });

    expect(api.stored()).toBe(TOKEN);
    expect(mockInvoke).toHaveBeenCalledWith("set_tmdb_credential", {
      profileId: "p1",
      credential: TOKEN,
    });
    // Only the hint is rendered; the token is nowhere in the page.
    expect((await screen.findByLabelText("Saved TMDB token")).textContent).toContain("••••WXYZ");
    expect(document.body.innerHTML).not.toContain(TOKEN.slice(0, 20));
    expect(screen.queryByLabelText("TMDB API Read Access Token")).toBeNull();
  });

  it("never sends the credential with other settings", async () => {
    backend();
    await renderSection();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Use TMDB" }));
    });
    const call = mockInvoke.mock.calls.find(([c]) => c === "set_profile_settings");
    expect(call).toBeDefined();
    expect(JSON.stringify(call?.[1])).not.toContain("tmdbApiKey");
  });

  it("can replace or remove a saved token without revealing it", async () => {
    const api = backend();
    await renderSection();
    fireEvent.change(screen.getByLabelText("TMDB API Read Access Token"), {
      target: { value: TOKEN },
    });
    await act(async () => {
      fireEvent.click(tmdb().getByRole("button", { name: "Save" }));
    });

    fireEvent.click(await tmdb().findByRole("button", { name: "Replace" }));
    const input = screen.getByLabelText("TMDB API Read Access Token") as HTMLInputElement;
    // The replace field starts empty: the saved token is never pre-filled.
    expect(input.value).toBe("");

    fireEvent.click(tmdb().getByRole("button", { name: "Cancel" }));
    fireEvent.click(tmdb().getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove the TMDB token?");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove token" }));
    });
    expect(api.stored()).toBeNull();
    expect(await screen.findByLabelText("TMDB API Read Access Token")).toBeTruthy();
  });

  it("keeps the fanart.tv key separate and write-only", async () => {
    const api = backend();
    await renderSection();
    const key = "0123456789abcdef0123456789abcdef";
    fireEvent.change(screen.getByLabelText("fanart.tv Project API key"), {
      target: { value: key },
    });
    await act(async () => {
      fireEvent.click(fanart().getByRole("button", { name: "Save" }));
    });
    expect(api.fanart()).toBe(key);
    expect(api.stored()).toBeNull();
    expect((await screen.findByLabelText("Saved fanart.tv key")).textContent).toContain("••••cdef");
    expect(document.body.innerHTML).not.toContain(key.slice(0, 16));
    // TMDB is still asking for its own token.
    expect(screen.getByLabelText("TMDB API Read Access Token")).toBeTruthy();

    fireEvent.click(fanart().getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove the fanart.tv key?");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove key" }));
    });
    expect(api.fanart()).toBeNull();
  });
});
