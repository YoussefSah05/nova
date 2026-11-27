import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ConfirmProvider } from "./components/ConfirmProvider";
import { queryClient } from "./lib/queryClient";
import { startWindowEnvironment } from "./lib/windowEnvironment";
import { LazyMotion, domAnimation, MotionConfig } from "motion/react";
// Self-hosted fonts (offline-first — bundled by Vite, no runtime CDN).
// SF Pro (system) = interface; Inter = non-Apple fallback; Bricolage = display.
import "@fontsource-variable/inter";
import "@fontsource-variable/bricolage-grotesque";
import "./styles/globals.css";

startWindowEnvironment();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  </React.StrictMode>
);

// Hand over from the static boot mark once React has painted. createRoot commits
// asynchronously, so wait two frames; removal is unconditional, never stuck.
requestAnimationFrame(() =>
  requestAnimationFrame(() => {
    const boot = document.getElementById("nova-boot");
    if (!boot) return;
    boot.dataset.done = "";
    window.setTimeout(() => boot.remove(), 250);
  })
);
