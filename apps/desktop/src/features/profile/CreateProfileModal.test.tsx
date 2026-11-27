import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CreateProfileModal } from "./CreateProfileModal";
import { avatarInk } from "./launch";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Add profile</button>
      {open && <CreateProfileModal onConfirm={vi.fn()} onCancel={() => setOpen(false)} />}
    </>
  );
}

describe("Profile form accessibility", () => {
  it("contains keyboard focus and restores the opener after Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Add profile" });
    await user.click(opener);
    expect(screen.getByRole("dialog", { name: "New Profile" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Create" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("preserves a saved color and form values when saving fails, then retries", async () => {
    const user = userEvent.setup();
    const confirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("Couldn’t save the profile."))
      .mockResolvedValue(undefined);
    render(<CreateProfileModal onConfirm={confirm} onCancel={vi.fn()} initialColor="#e0a33e" />);
    expect(screen.getByRole("button", { name: "Current colour" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription("Name is required.");
    await user.type(screen.getByLabelText("Name"), "  Alex  ");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save the profile.");
    expect(screen.getByLabelText("Name")).toHaveValue("  Alex  ");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(confirm).toHaveBeenLastCalledWith("Alex", "#e0a33e");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("blocks duplicate submissions and dismissal during a save", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const confirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const cancel = vi.fn();
    render(<CreateProfileModal onConfirm={confirm} onCancel={cancel} initialName="Alex" />);
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Enter}{Escape}");
    expect(confirm).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => finish());
  });

  it("chooses contrasting ink for bright and dark saved avatar colors", () => {
    expect(avatarInk("#e0a33e")).toBe("var(--color-background)");
    expect(avatarInk("#376f73")).toBe("var(--color-foreground)");
  });
});
