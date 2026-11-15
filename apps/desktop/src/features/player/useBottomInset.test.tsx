import { useRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useBottomInset } from "./useBottomInset";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Probe({ visible }: { visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const inset = useBottomInset(ref, visible);
  return (
    <div>
      <div ref={ref} style={{ paddingTop: "48px" }} />
      <output>{inset}</output>
    </div>
  );
}

describe("useBottomInset", () => {
  it("is the bar's height without its top padding, and 0 while hidden", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(140);
    const view = render(<Probe visible />);
    expect(screen.getByRole("status")).toHaveTextContent("92");
    view.rerender(<Probe visible={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("0");
  });
});
