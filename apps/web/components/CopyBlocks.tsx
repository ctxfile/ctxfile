"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Progressive enhancement: gives every `.prose pre` a copy key.
 * The text is captured before the button is injected, so the button's own
 * label never contaminates the clipboard. Re-runs on client-side navigation;
 * blocks that already have a key are skipped.
 */
export function CopyBlocks() {
  const pathname = usePathname();

  useEffect(() => {
    const blocks = document.querySelectorAll<HTMLPreElement>(".prose pre");
    const dispose: (() => void)[] = [];
    for (const pre of blocks) {
      if (pre.closest(".cs-code") || pre.querySelector(".pre-copy")) continue;
      const text = (pre.textContent ?? "").replace(/\n$/, "");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pre-copy";
      button.textContent = "copy";
      button.setAttribute("aria-label", "Copy to clipboard");
      let timer: number | undefined;
      button.addEventListener("click", async () => {
        button.disabled = true;
        window.clearTimeout(timer);
        try {
          await navigator.clipboard.writeText(text);
          button.dataset.copied = "true";
          button.textContent = "Copied";
        } catch {
          delete button.dataset.copied;
          button.textContent = "Select text";
        } finally {
          button.disabled = false;
          if (button.isConnected) timer = window.setTimeout(() => {
            delete button.dataset.copied;
            button.textContent = "copy";
          }, 2000);
        }
      });
      pre.appendChild(button);
      dispose.push(() => { window.clearTimeout(timer); button.remove(); });
    }
    return () => { for (const cleanup of dispose) cleanup(); };
  }, [pathname]);

  return null;
}
