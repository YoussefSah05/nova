import { lazy, Suspense, useEffect, useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeatureBoundary, FeatureOverlay } from "./FeatureBoundary";
import { CreateProfileModal } from "@/features/profile/CreateProfileModal";

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("Deferred feature states", () => {
  it("cancels pending code with Escape, restores focus, and never mounts a late result", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ default: () => React.ReactNode }>();
    const mounted = vi.fn();
    const Feature = lazy(() => pending.promise);
    function Ready() {
      useEffect(mounted, []);
      return <p>Ready</p>;
    }
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Play</button>
          {open && (
            <FeatureBoundary label="the player" overlay onCancel={() => setOpen(false)}>
              <Suspense
                fallback={<FeatureOverlay label="the player" onCancel={() => setOpen(false)} />}
              >
                <Feature />
              </Suspense>
            </FeatureBoundary>
          )}
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Play" });
    await user.click(opener);
    expect(screen.getByRole("dialog", { name: "Opening the player" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());
    await act(async () => pending.resolve({ default: Ready }));
    expect(mounted).not.toHaveBeenCalled();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  it("hands focus to the real dialog after loading without restoring it to the background", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ default: () => React.ReactNode }>();
    const Feature = lazy(() => pending.promise);
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Add profile</button>
          {open && (
            <Suspense
              fallback={<FeatureOverlay label="your profile" onCancel={() => setOpen(false)} />}
            >
              <Feature />
            </Suspense>
          )}
        </>
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Add profile" }));
    await act(async () =>
      pending.resolve({
        default: () => <CreateProfileModal onConfirm={vi.fn()} onCancel={vi.fn()} />,
      })
    );
    await screen.findByRole("dialog", { name: "New Profile" });
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
    expect(screen.queryByRole("dialog", { name: "Opening your profile" })).not.toBeInTheDocument();
  });

  it("replaces a rejected load with recovery actions and allows returning", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const user = userEvent.setup();
    const pending = deferred<{ default: () => React.ReactNode }>();
    const Feature = lazy(() => pending.promise);
    const cancel = vi.fn();
    render(
      <FeatureBoundary label="settings" overlay onCancel={cancel}>
        <Suspense fallback={<FeatureOverlay label="settings" onCancel={cancel} />}>
          <Feature />
        </Suspense>
      </FeatureBoundary>
    );
    await act(async () => pending.reject(new Error("Local asset unavailable")));
    expect(
      await screen.findByRole("dialog", { name: "Couldn’t open settings" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload Nova" })).toBeInTheDocument();
    expect(screen.queryByText("Local asset unavailable")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
});
