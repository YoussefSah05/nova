import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PanelOptions, PlayerPanel, type PanelRow } from "./PlayerPanel";

afterEach(cleanup);

function Harness({
  onAction = vi.fn(),
  initial = null,
}: {
  onAction?: () => void;
  initial?: { page: string | null } | null;
}) {
  const [state, setState] = useState<{ page: string | null } | null>(initial);
  const [speed, setSpeed] = useState("1");
  const rows: PanelRow[] = [
    {
      id: "speed",
      label: "Speed",
      value: speed === "1" ? "Normal" : `${speed}×`,
      page: ({ back }) => (
        <PanelOptions
          label="Playback speed"
          options={["0.5", "1", "2"].map((r) => ({
            key: r,
            label: r === "1" ? "Normal" : `${r}×`,
            checked: r === speed,
          }))}
          onSelect={(key) => {
            setSpeed(key);
            back();
          }}
        />
      ),
    },
    { id: "help", label: "Keyboard shortcuts", value: "?", onActivate: onAction },
  ];
  return (
    <div>
      <button>Outside</button>
      <PlayerPanel
        label="Settings"
        icon={<span>⚙</span>}
        rows={rows}
        open={state !== null}
        page={state?.page ?? null}
        onOpenChange={(open) => setState(open ? { page: null } : null)}
        onPage={(page) => setState({ page })}
      />
    </div>
  );
}

const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

describe("PlayerPanel", () => {
  it("shows rows with their values and opens a sub-page with the choice focused", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Settings" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("dialog", { name: "Settings" });
    expect(panel).toHaveTextContent("SpeedNormal");
    expect(document.activeElement).toHaveTextContent("Speed");

    fireEvent.click(screen.getByRole("button", { name: /^Speed/ }));
    expect(screen.getByRole("dialog", { name: "Settings: Speed" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Playback speed" })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Normal" }));
  });

  it("returns to the root on a choice, with the new value and the row focused", () => {
    render(<Harness initial={{ page: "speed" }} />);
    fireEvent.click(screen.getByRole("radio", { name: "2×" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveTextContent("Speed2×");
    expect(document.activeElement).toHaveAttribute("data-panel-row", "speed");
  });

  it("moves with Up and Down, steps back on Escape and then closes to the trigger", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    press("ArrowDown");
    expect(document.activeElement).toHaveTextContent("Keyboard shortcuts");
    press("ArrowDown");
    expect(document.activeElement).toHaveTextContent("Keyboard shortcuts");
    press("ArrowUp");
    expect(document.activeElement).toHaveTextContent("Speed");

    fireEvent.click(document.activeElement!);
    press("Escape");
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute("data-panel-row", "speed");
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Settings" }));
  });

  it("goes back with the Back button", () => {
    render(<Harness initial={{ page: "speed" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute("data-panel-row", "speed");
  });

  it("closes on a press outside and on an action row", () => {
    const onAction = vi.fn();
    render(<Harness onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.pointerDown(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /Keyboard shortcuts/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("leaves Escape alone while closed", () => {
    render(<Harness />);
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  });

  it("brings lost focus back on Up or Down and closes when focus leaves", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(document.body, { key: "ArrowDown" })).toBe(false);
    expect(document.activeElement).toHaveTextContent("Speed");

    act(() => screen.getByRole("button", { name: "Outside" }).focus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Outside" }));
  });
});
