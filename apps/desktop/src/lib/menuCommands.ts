//! Commands from the native menu bar (`menu:command`, sent by the macOS
//! integration in Rust). One Tauri listener fans out to the providers that act
//! on them; outside Tauri nothing is ever delivered.

import { listen } from "@tauri-apps/api/event";

type Handler = (command: string) => void;

const handlers = new Set<Handler>();
let listening = false;

export function dispatchMenuCommand(command: string) {
  handlers.forEach((handler) => handler(command));
}

export function onMenuCommand(handler: Handler): () => void {
  handlers.add(handler);
  if (!listening && "__TAURI_INTERNALS__" in window) {
    listening = true;
    void listen<string>("menu:command", (event) => dispatchMenuCommand(event.payload));
  }
  return () => {
    handlers.delete(handler);
  };
}
