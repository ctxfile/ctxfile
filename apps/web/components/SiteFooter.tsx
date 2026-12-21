import Link from "next/link";
import { BrandMark } from "@/components/SiteNav";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { href: "/#features", label: "Features" },
      { href: "/docs/pro", label: "Pro" },
      { href: "/pricing", label: "Pricing" },
      { href: "/security", label: "Security" },
      { href: "/changelog", label: "Changelog" },
      { href: "/design", label: "Design system" },
    ],
  },
  {
    title: "Docs",
    links: [
      { href: "/docs", label: "Quickstart" },
      { href: "/docs/threads", label: "Threads and handoffs" },
      { href: "/docs/connectors", label: "Connectors" },
      { href: "/docs/privacy", label: "Privacy & redaction" },
      { href: "/docs/clients", label: "MCP clients" },
    ],
  },
  {
    title: "Ecosystem",
    links: [
      { href: "https://modelcontextprotocol.io", label: "MCP specification", external: true },
      { href: "https://github.com/ctxfile/ctxfile", label: "GitHub", external: true },
      { href: "https://www.npmjs.com/package/ctxfile", label: "npm", external: true },
      { href: "/convention", label: "The .ctxfile convention" },
      { href: "/docs/pro", label: "Offline licensing" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer>
      <div className="wrap">
        <div className="foot-grid">
          <div className="foot-brand">
            <p className="wordmark">
              <BrandMark />
              ctxfile
            </p>
            <p className="foot-claims">
              Local handoffs work without an account. Product telemetry is off by default.
              Your agent controls what it sends to its model provider.
            </p>
          </div>
          {COLUMNS.map((col) => (
            <nav key={col.title} className="foot-col" aria-label={col.title}>
              <p className="foot-col-title">{col.title}</p>
              {col.links.map((l) =>
                "external" in l && l.external ? (
                  <a key={l.label} href={l.href} rel="noopener">
                    {l.label}
                  </a>
                ) : (
                  <Link key={l.label} href={l.href}>
                    {l.label}
                  </Link>
                )
              )}
            </nav>
          ))}
        </div>
        <div className="foot-base">
          <span>© 2026 ctxfile · Apache-2.0</span>
          <span className="foot-tag">Open source · Local by default</span>
        </div>
      </div>
    </footer>
  );
}
