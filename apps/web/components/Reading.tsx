import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import Link from "next/link";
import { DocsPager } from "./DocsSidebar";
import { PageIntro, type Topic } from "./PageIntro";

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function Reading({ children }: { children: ReactNode }) {
  const sections: { id: string; title: string }[] = [];
  const body = Children.map(children, (node) => {
    if (!isValidElement<{ id?: string; children: ReactNode }>(node) || node.type !== "h2") return node;
    const title = node.props.children;
    if (typeof title !== "string") return node;
    const id = node.props.id ?? slugifyHeading(title);
    sections.push({ id, title });
    return cloneElement(node, { id });
  });
  return (
    <div className="reading-grid">
      <nav className="contents" aria-label="On this page">
        <strong>On this page</strong>
        <div>
          {sections.map(({ id, title }) => (
            <a key={id} href={`#${id}`}>
              {title}
            </a>
          ))}
        </div>
      </nav>
      <div className="prose">{body}</div>
    </div>
  );
}

type GuideProps = { group: string; title: string; topic: Topic; summary: ReactNode; children: ReactNode };

export function Guide({ group, title, topic, summary, children }: GuideProps) {
  return (
    <article className="guide">
      <PageIntro
        label={
          <>
            <Link href="/docs">Docs</Link>
            <span>/</span>
            {group}
          </>
        }
        title={title}
        topic={topic}
      >
        {summary}
      </PageIntro>
      <Reading>
        {children}
        <DocsPager />
      </Reading>
    </article>
  );
}
