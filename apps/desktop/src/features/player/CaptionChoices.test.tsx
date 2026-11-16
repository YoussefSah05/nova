import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptionChoices } from "./CaptionChoices";

afterEach(cleanup);
describe("caption translation controls", () => {
  it("selects dual mode and a local target without restarting playback", () => {
    const onChange = vi.fn();
    const onTargetChange = vi.fn();
    const onDone = vi.fn();
    render(
      <CaptionChoices
        mode="dual"
        onChange={onChange}
        onTargetChange={onTargetChange}
        onDone={onDone}
        targetLang="fr"
      />
    );
    expect(screen.getByRole("radio", { name: "Source + translation" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    fireEvent.click(screen.getByRole("radio", { name: "Arabic" }));
    expect(onTargetChange).toHaveBeenCalledWith("ar");
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Translation" }));
    expect(onChange).toHaveBeenCalledWith("translation");
    expect(onDone).toHaveBeenCalledOnce();
  });
  it("offers retry on model failures and disables unsupported live captions", () => {
    const retry = vi.fn();
    const props = { mode: "source" as const, onChange: vi.fn() };
    const view = render(
      <CaptionChoices
        {...props}
        translationNote="Model unavailable"
        translationFailed
        onRetryTranslation={retry}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry translation" }));
    expect(retry).toHaveBeenCalledOnce();
    view.rerender(<CaptionChoices {...props} isLive />);
    expect(screen.getByRole("radio", { name: "Translation" })).toBeDisabled();
    expect(screen.getByText("Live AI captions are not available yet.")).toBeInTheDocument();
  });
});
