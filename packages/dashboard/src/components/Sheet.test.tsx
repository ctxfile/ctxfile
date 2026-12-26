import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import styles from "../styles.css?raw";
import { Sheet } from "./Sheet";

const sheet = (onClose: () => void) => (
  <Sheet title="Why?" onClose={onClose}>
    <textarea aria-label="Reason" />
    <div className="sheet-actions">
      <button type="button">Reject</button>
    </div>
  </Sheet>
);

describe("Sheet", () => {
  it("takes the focus on a button that does no harm, and gives it back when it closes", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    const { unmount } = render(sheet(vi.fn()));
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("leaves the user where they are typing when the page behind it renders again", () => {
    const { rerender } = render(sheet(vi.fn()));
    screen.getByRole("textbox").focus();
    const close = vi.fn();
    rerender(sheet(close));
    expect(screen.getByRole("textbox")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("closes from its button and from outside, not from inside", () => {
    const close = vi.fn();
    render(sheet(close));
    fireEvent.click(screen.getByRole("textbox"));
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("is never higher than the window, and scrolls inside instead", () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = styles;
    render(sheet(vi.fn()));
    const { overflowY, maxHeight } = getComputedStyle(screen.getByRole("dialog"));
    style.remove();
    expect(overflowY).toBe("auto");
    expect(maxHeight).toMatch(/100dvh/);
  });

  it("keeps the keyboard inside", () => {
    render(sheet(vi.fn()));
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Reject" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  });
});
