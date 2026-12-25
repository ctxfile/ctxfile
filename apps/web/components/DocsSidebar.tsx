"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";

interface DocLink {
  href: string;
  label: string;
  terms?: string;
}

interface DocGroup {
  title: string;
  links: DocLink[];
}

const DOCS_NAV: DocGroup[] = [
  {
    title: "Getting started",
    links: [
      { href: "/docs", label: "Quickstart" },
      {
        href: "/docs/clients",
        label: "Client setup",
        terms: "connect cursor claude code codex mcp vs code editor gemini cli",
      },
      { href: "/docs/automatic", label: "Make it automatic" },
      { href: "/docs/dashboard", label: "Dashboard" },
    ],
  },
  {
    title: "Mac preview",
    links: [
      { href: "/docs/mac", label: "Mac setup", terms: "install application apple silicon project history" },
      {
        href: "/docs/providers",
        label: "Provider sign-in",
        terms:
          "account billing cli subscription api key chatgpt codex claude gemini antigravity muse grok ollama",
      },
      {
        href: "/docs/lead",
        label: "Lead mode",
        terms: "collaborate team delegate tag mention assistant switch model",
      },
    ],
  },
  {
    title: "Reference",
    links: [
      { href: "/docs/cli", label: "CLI reference" },
      { href: "/docs/mcp", label: "MCP surface" },
      { href: "/docs/configuration", label: "Configuration" },
      { href: "/docs/connectors", label: "Connectors" },
      { href: "/convention", label: "The .ctxfile convention" },
    ],
  },
  {
    title: "Guides",
    links: [
      { href: "/docs/ingest", label: "Session sync" },
      { href: "/docs/memory", label: "Memory import" },
      { href: "/docs/threads", label: "Threads & handoff" },
      { href: "/docs/tasks", label: "Tasks between agents" },
      { href: "/docs/export", label: "Cloud agents" },
      { href: "/docs/local-models", label: "Local models" },
      { href: "/docs/webchat", label: "Web chatbots", terms: "chatgpt remote connectors claude gemini grok" },
    ],
  },
  {
    title: "Features",
    links: [
      { href: "/docs/pro", label: "Turn features on", terms: "pro sessions memory consult voice allow" },
      { href: "/docs/playbooks", label: "Playbooks" },
      { href: "/docs/sync", label: "Sync & roaming" },
    ],
  },
  {
    title: "Trust",
    links: [
      { href: "/docs/privacy", label: "Privacy & redaction" },
      { href: "/security", label: "Security overview" },
    ],
  },
];

const pages = DOCS_NAV.flatMap((group) => group.links).filter((link) => link.href.startsWith("/docs"));

export function DocsPager() {
  const path = usePathname();
  const i = pages.findIndex((item) => item.href === path);
  if (i < 0) return null;
  return (
    <nav className="docs-pager" aria-label="More documentation">
      {[pages[i - 1], pages[i + 1]].map(
        (page, index) =>
          page && (
            <Link key={page.href} href={page.href} rel={index ? "next" : "prev"}>
              <small>{index ? "Next" : "Previous"}</small>
              {page.label}
            </Link>
          ),
      )}
    </nav>
  );
}

export function DocsSidebar() {
  const pathname = usePathname();
  return <DocTopics key={pathname} pathname={pathname} />;
}

function DocTopics({ pathname }: { pathname: string }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const words = query.trim().toLowerCase().split(/\s+/);
  const groups = DOCS_NAV.map((group) => ({
    ...group,
    links: group.links.filter((item) => {
      const keywords = [group.title, item.label, item.terms, item.href].join(" ").toLowerCase();
      return words.every((word) => keywords.includes(word));
    }),
  })).filter((group) => group.links.length > 0);
  return (
    <nav className="docs-side" aria-label="Documentation">
      <button
        className="docs-toggle"
        type="button"
        aria-controls="doc-links"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setQuery("");
        }}
      >
        {open ? "Close docs" : "Browse docs"}
      </button>
      <div id="doc-links" data-open={open}>
        <input
          type="search"
          value={query}
          aria-label="Filter documentation"
          placeholder="Find a topic…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
          }}
        />
        {groups.length === 0 && <p role="status">No matching topics. Try “Mac” or “MCP”.</p>}
        {groups.map((group) => (
          <div key={group.title} className="docs-group-wrap">
            <span className="docs-group">{group.title}</span>
            {group.links.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                data-active={pathname === item.href || undefined}
                aria-current={pathname === item.href ? "page" : undefined}
                onClick={() => {
                  setOpen(false);
                  setQuery("");
                }}
              >
                {item.label}
              </Link>
            ))}
          </div>
        ))}
      </div>
    </nav>
  );
}
