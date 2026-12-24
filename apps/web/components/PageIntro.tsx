import Image from "next/image";
import type { ReactNode } from "react";

export type Topic =
  | "agents"
  | "chat"
  | "check"
  | "clock"
  | "export"
  | "list"
  | "panel"
  | "settings"
  | "shield"
  | "spark"
  | "switch"
  | "terminal"
  | "thread";

export function TopicArt({ topic, priority = false }: { topic: Topic; priority?: boolean }) {
  return (
    <div className="topic-art" aria-hidden="true">
      <svg viewBox="0 0 500 260" fill="none">
        {[-1, 1].map((side) => (
          <g key={side} transform={side === 1 ? undefined : "rotate(180 250 130)"}>
            <path d="M0 55h75l58 58h103M0 130h230M0 209h51l60-60h119M0 175h40l15-15h31M0 89h57l15 15h35" />
            <path className="pulse" d="M0 209h51l60-60h119M0 55h75l58 58h103" />
            <circle cx="86" cy="160" r="3" />
            <circle cx="107" cy="104" r="3" />
          </g>
        ))}
      </svg>
      <Image src={`/topics/${topic}.webp`} alt="" width={480} height={460} priority={priority} />
    </div>
  );
}

type Intro = { label: ReactNode; title: string; topic: Topic; children: ReactNode };

export function PageIntro({ label, title, topic, children }: Intro) {
  return (
    <header className="page-intro">
      <div className="intro-label">{label}</div>
      <h1>{title}</h1>
      <div className="intro-summary">{children}</div>
      <TopicArt topic={topic} priority />
    </header>
  );
}
