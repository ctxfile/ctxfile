import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { VIEWS } from "../lib/views";
import { Sidebar } from "./Sidebar";

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const props = {
    active: "overview" as const,
    onNavigate: vi.fn(),
    version: "1.2.3",
    collapsed: false,
    onToggleCollapsed: vi.fn(),
    mobileOpen: false,
    onCloseMobile: vi.fn(),
    ...overrides,
  };
  render(<Sidebar {...props} />);
  return props;
}

describe("Sidebar", () => {
  it("renders every view grouped, marks the active one, and shows the version", () => {
    renderSidebar();
    expect(screen.getByRole("button", { name: /overview/i })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getByText("Agents")).toBeInTheDocument();
    expect(screen.getByText("v1.2.3")).toBeInTheDocument();
  });

  it("opens every view for everyone, each with its own key", () => {
    const { onNavigate } = renderSidebar();
    for (const view of VIEWS) {
      const item = screen.getByRole("button", { name: new RegExp(`^${view.label}`) });
      expect(item).toHaveTextContent(view.shortcut);
      fireEvent.click(item);
      expect(onNavigate).toHaveBeenLastCalledWith(view.id);
    }
    expect(new Set(VIEWS.map((view) => view.shortcut)).size).toBe(VIEWS.length);
  });

  it("navigates and closes the mobile drawer on click", () => {
    const props = renderSidebar({ mobileOpen: true });
    fireEvent.click(screen.getByRole("button", { name: /^git/i }));
    expect(props.onNavigate).toHaveBeenCalledWith("git");
    expect(props.onCloseMobile).toHaveBeenCalled();
  });

  it("toggles collapse and exposes the collapsed state", () => {
    const props = renderSidebar({ collapsed: true });
    expect(screen.getByRole("navigation", { name: "Views" })).toHaveClass("is-collapsed");
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(props.onToggleCollapsed).toHaveBeenCalled();
  });
});
