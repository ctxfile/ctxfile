import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Blog from "../app/blog/page";
import Quickstart from "../app/docs/page";
import { ArticleBody } from "../components/blog/ArticleBody";
import { ThemeToggle } from "../components/ThemeToggle";
import { blogPosts } from "../data/blog";

vi.mock("next/navigation", () => ({ usePathname: () => "/docs" }));

beforeEach(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

function checkContents() {
  const contents = screen.getByRole("navigation", { name: "On this page" });
  const sections = within(contents).getAllByRole("link");
  expect(sections.length).toBeGreaterThan(1);
  expect(sections).toHaveLength(document.querySelectorAll(".prose > h2").length);
  for (const link of sections) {
    const id = link.getAttribute("href")?.slice(1);
    expect(id).toBeTruthy();
    expect(document.getElementById(id ?? "")?.textContent).toBe(link.textContent);
  }
}

it("links to quickstart sections without changing published fragment URLs", () => {
  render(<Quickstart />);
  checkContents();
  expect(document.getElementById("resume")?.textContent).toBe("Save and resume");
  expect(screen.getByRole("link", { name: /Next Client setup/ }).getAttribute("href")).toBe("/docs/clients");
});

it("lists every article with its own topic image and original publication date", () => {
  const { container } = render(<Blog />);
  expect(container.querySelectorAll(".blog-card")).toHaveLength(blogPosts.length);
  for (const post of blogPosts) {
    const link = screen.getByRole("link", { name: post.title });
    expect(link.getAttribute("href")).toBe("/blog/" + post.slug);
    const card = link.closest("li");
    expect(card?.querySelector("img")?.getAttribute("src")).toContain(post.topic + ".webp");
    expect(card?.querySelector("time")?.dateTime).toBe(post.date);
    expect(post.updated >= post.date).toBe(true);
  }
});

it.each(blogPosts)("links the table of contents to the headings in $slug", ({ body }) => {
  render(
    <ArticleBody markdown={body}>
      <aside>Next guide</aside>
    </ArticleBody>,
  );
  checkContents();
  expect(screen.getByText("Next guide").closest(".prose")).toBeTruthy();
});

it.each(["dark", "light"])("persists a deliberate theme change from %s", (initial) => {
  document.documentElement.dataset.theme = initial;
  render(<ThemeToggle />);
  const button = screen.getByRole("button", { name: "Toggle color theme" });
  fireEvent.click(button);
  const selected = initial === "dark" ? "light" : "dark";
  expect(document.documentElement.dataset.theme).toBe(selected);
  expect(localStorage.getItem("cb-theme")).toBe(selected);
  fireEvent.click(button);
  expect(localStorage.getItem("cb-theme")).toBe(initial);
});

it("changes the palette even when preference storage is blocked", () => {
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("Blocked");
  });
  render(<ThemeToggle />);
  fireEvent.click(screen.getByRole("button", { name: "Toggle color theme" }));
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(localStorage.getItem("cb-theme")).toBeNull();
});
