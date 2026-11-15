import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PlayerShortcutsSheet } from "./PlayerShortcutsSheet";

describe("PlayerShortcutsSheet", () => {
  it("moves focus in on open, keeps Tab inside and restores focus on close", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { rerender } = render(<PlayerShortcutsSheet open isLive={false} onClose={vi.fn()} />);
    const close = screen.getByRole("button", { name: "Close keyboard shortcuts" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab" });
    expect(close).toHaveFocus();
    rerender(<PlayerShortcutsSheet open={false} isLive={false} onClose={vi.fn()} />);
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("closes from the backdrop but not from inside the dialog", () => {
    const onClose = vi.fn();
    const { container } = render(<PlayerShortcutsSheet open isLive={false} onClose={onClose} />);
    fireEvent.pointerDown(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(container.firstElementChild as Element);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leaves out film-only keys on live TV", () => {
    render(<PlayerShortcutsSheet open isLive onClose={vi.fn()} />);
    expect(screen.queryByText("Slower or faster")).toBeNull();
    expect(screen.getByText("Play or pause")).toBeInTheDocument();
  });
});
