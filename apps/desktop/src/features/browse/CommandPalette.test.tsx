import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";
import { CreateProfileModal } from "@/features/profile/CreateProfileModal";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});
beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue([]);
});

function Harness() {
  const [open, setOpen] = useState(false);
  const [destination, setDestination] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Search Nova</button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        profileId="test-profile"
        sourceId={1}
        onActivate={vi.fn()}
        onGoToTab={vi.fn()}
        onOpenSettings={() => setDestination(true)}
        onAddPlaylist={vi.fn()}
        onSwitchProfile={vi.fn()}
        onRefresh={vi.fn()}
      />
      {destination && (
        <CreateProfileModal
          title="Destination settings"
          onCancel={() => setDestination(false)}
          onConfirm={vi.fn()}
        />
      )}
    </>
  );
}

describe("Command palette", () => {
  it("contains focus and restores the search button after Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Search Nova" });
    await user.click(opener);
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(input).toHaveFocus());
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Close command palette" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("keeps focus in the destination dialog when an action opens it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Search Nova" }));
    await user.click(screen.getByRole("option", { name: "Open Settings" }));
    expect(await screen.findByRole("dialog", { name: "Destination settings" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
  });

  it("reports partial search failure and retries the real query", async () => {
    const user = userEvent.setup();
    let fail = true;
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "search_movies" && fail) throw new Error("Search unavailable");
      return [];
    });
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Search Nova" }));
    await user.type(screen.getByRole("combobox"), "Arrival");
    expect(await screen.findByRole("alert")).toHaveTextContent("Some results couldn’t be loaded.");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(
        mocks.invoke.mock.calls.filter(([command]) => command === "search_movies")
      ).toHaveLength(2)
    );
    expect(mocks.invoke).toHaveBeenLastCalledWith("semantic_search_series", {
      profileId: "test-profile",
      sourceId: 1,
      query: "Arrival",
      limit: 6,
    });
  });
});
