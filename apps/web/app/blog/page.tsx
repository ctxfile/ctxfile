import { PageIntro, TopicArt } from "@/components/PageIntro";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteNav } from "@/components/SiteNav";
import { getSortedPosts } from "@/data/blog";
import { formatPostDate } from "@/lib/date";
import { toJsonLd } from "@/lib/jsonld";
import type { Metadata } from "next";
import Link from "next/link";

const SITE_URL = "https://ctxfile.dev";

export const metadata: Metadata = {
  title: "Working across agents | ctxfile blog",
  description:
    "Guides on carrying project context between AI coding agents: Claude Code, Cursor, Codex CLI, Obsidian vaults, and building local-first MCP servers.",
  alternates: { canonical: "/blog" },
  openGraph: {
    title: "Working across agents | ctxfile blog",
    description: "Guides on carrying project context between AI coding agents.",
    type: "website",
    url: "/blog",
    siteName: "ctxfile",
  },
};

export default function BlogIndex() {
  const posts = getSortedPosts();

  // A Blog + itemList so the index itself is eligible to surface, not only the
  // individual posts.
  const listJsonLd = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: "ctxfile blog",
    url: `${SITE_URL}/blog`,
    blogPost: posts.map((post) => ({
      "@type": "BlogPosting",
      headline: post.title,
      description: post.excerpt,
      datePublished: post.date,
      dateModified: post.updated,
      url: `${SITE_URL}/blog/${post.slug}`,
    })),
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: toJsonLd(listJsonLd) }} />
      <SiteNav />

      <main className="wrap blog-index">
        <PageIntro label="ctxfile blog" title="Working across agents" topic="spark">
          Field tests and engineering guides for teams building with AI. See what carries over when you change
          leads, connect tools or start a new session.
        </PageIntro>

        <ul className="blog-list">
          {posts.map((post) => (
            <li key={post.slug} className="blog-card">
              <TopicArt topic={post.topic} />
              <p className="blog-card-meta">
                <span className="blog-card-cat">{post.category}</span>
                <time dateTime={post.date}>{formatPostDate(post.date)}</time>
                <span>{post.readTime}</span>
              </p>
              <h2>
                <Link href={`/blog/${post.slug}`}>{post.title}</Link>
              </h2>
              <p className="blog-card-excerpt">{post.excerpt}</p>
              <span className="blog-card-more" aria-hidden="true">
                Read article →
              </span>
            </li>
          ))}
        </ul>
      </main>

      <SiteFooter />
    </>
  );
}
