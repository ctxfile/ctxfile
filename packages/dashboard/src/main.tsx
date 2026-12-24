import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { captureToken } from "./lib/token";
import "./styles.css";

/**
 * Demo build (ctxfile.dev/demo): the API is answered in-page from fixtures so
 * the real dashboard can be explored without installing anything. The flag is
 * baked in at build time; a normal `ctxfile ui` build never includes the mock.
 */
// `vite build --mode demo` (portable: no shell env syntax, so Windows CI builds it too).
const DEMO = import.meta.env.MODE === "demo";

async function boot(): Promise<void> {
  let requestedView: string | null = null;
  // Set the palette before waiting for the demo fixtures.
  const fallback = DEMO && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  try {
    const saved = localStorage.getItem("cb-theme");
    document.documentElement.dataset["theme"] = saved === "light" || saved === "dark" ? saved : fallback;
  } catch {
    document.documentElement.dataset["theme"] = fallback;
  }

  if (DEMO) {
    const { installMockServer } = await import("./demo/mockServer");
    installMockServer();
    // Keep a deep link like /demo/#/playbooks: the token capture below strips
    // the whole fragment, so the view part is restored afterwards.
    const fragment = window.location.hash.replace(/^#/, "");
    if (fragment.startsWith("/")) requestedView = fragment;
    if (!/[#&]token=/.test(window.location.hash)) window.location.hash = "#token=demo";
    document.documentElement.dataset["demo"] = "true";
  }

  // Capture the #token fragment before rendering.
  captureToken();
  if (requestedView !== null) window.history.replaceState(null, "", `#${requestedView}`);

  const container = document.getElementById("root");
  if (container === null) throw new Error("missing #root element");

  createRoot(container).render(
    <StrictMode>
      <App demo={DEMO} />
    </StrictMode>
  );
}

void boot();
