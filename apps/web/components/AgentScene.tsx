"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { ClientMark } from "./ClientMarks";
import "./scene.css";

// The floor uses the same camera angle as the rendered keys. Reflect one
// set of traces into four quadrants so the routes meet at the same socket.
const agents = [
  { name: "ChatGPT", x: -1, y: -1 },
  { name: "Claude", x: 1, y: -1 },
  { name: "Gemini", x: -1, y: 1 },
  { name: "Grok", x: 1, y: 1 },
] as const;

type AgentName = (typeof agents)[number]["name"];
const layers = ["base", "sheet", "middle", "face"];
const socket = { x: 360, y: 308 };
const offset = { x: 222, y: 168 };
const route = `M0 0 L152 86 Q158 90 158 96 V124 Q158 132 165 136 L${offset.x} ${offset.y}`;

function keyPosition({ x, y }: (typeof agents)[number]) {
  // Lift each key 18 units above its end of the wire on the 720 × 560 stage.
  return {
    left: ((socket.x + x * offset.x) / 720) * 100 + "%",
    top: ((socket.y + y * offset.y - 18) / 560) * 100 + "%",
  };
}

const circuit = [
  "M30 0 L183 86 V123 L248 160 H352 L424 201",
  "M55 0 L197 80 V118 L251 148 H363 L429 185",
  "M0 15 L135 91 V133 L224 183 H274 L402 256",
  "M0 26 L121 94 V139 L220 195 H268 L369 252",
  "M0 44 L104 103 V151 L204 208",
  "M80 0 L237 89 H300 L393 36",
  "M174 0 L258 48 H324 L444 116",
  "M0 94 L72 135 V169 L340 321",
  "M0 184 L78 228 H116 L265 312",
  "M0 154 L49 181 V194 L272 321",
  "M0 123 L42 147 V171 L231 278",
  "M0 56 L91 108 V158 L322 289",
  "M106 0 L241 77 H297 L370 36",
  "M275 0 L315 23 H351 L440 73",
  "M220 170 L247 185 V209 L324 253",
  "M224 170 L170 200 V235 L291 303",
  "M63 162 L30 181 V273 L96 310",
];

function Floor({ lead }: { lead: AgentName }) {
  return (
    <svg className="signal-floor" viewBox="-90 -70 900 700" aria-hidden="true">
      <defs>
        <pattern id="lattice" width="76" height="43" patternUnits="userSpaceOnUse">
          <path d="M0 0 76 43 M76 0 0 43" fill="none" stroke="currentColor" strokeWidth=".65" />
          <circle cx="38" cy="21.5" r="1.3" fill="currentColor" />
        </pattern>
        <g id="traces" stroke="currentColor" fill="none" strokeLinejoin="round">
          {circuit.map((d) => (
            <path key={d} d={d} />
          ))}
          {[
            [300, 89],
            [204, 208],
            [275, 0],
            [78, 228],
            [183, 86],
            [72, 135],
            [324, 48],
            [42, 171],
            [63, 162],
          ].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="3" fill="currentColor" />
          ))}
        </g>
      </defs>
      <rect x="-90" y="-70" width="900" height="700" fill="url(#lattice)" />
      {agents.map(({ name, x, y }) => (
        <g
          key={name}
          transform={`translate(${socket.x} ${socket.y}) scale(${x} ${y})`}
          data-lead={name === lead}
        >
          <use href="#traces" />
          <path d={route} className="conduit" />
          <path d={route} className="current" pathLength="100" />
          <path d={route} className="packet" pathLength="100" />
          <circle cx="158" cy="108" r="3.5" className="junction" />
        </g>
      ))}
    </svg>
  );
}

export function AgentScene() {
  const [lead, setLead] = useState<AgentName>("ChatGPT");
  const [paused, setPaused] = useState(false);
  const scene = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = scene.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      element.toggleAttribute("data-offscreen", !entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={scene}
      className="agent-scene"
      role="group"
      aria-label="Choose a lead in the animation"
      data-paused={paused}
    >
      <Floor lead={lead} />
      <div className="thread-chip" aria-hidden="true">
        {layers.map((layer) => (
          <div className={layer} key={layer}>
            <Image src={`/scene/${layer}.webp`} alt="" width={640} height={614} priority />
          </div>
        ))}
      </div>
      {agents.map((agent) => (
        <button
          type="button"
          className="agent-key"
          key={agent.name}
          data-name={agent.name}
          style={keyPosition(agent)}
          aria-label={agent.name + " leads"}
          aria-pressed={lead === agent.name}
          onClick={() => setLead(agent.name)}
        >
          <span className="key-cap">
            <ClientMark name={agent.name} />
          </span>
          <span className="lead-label" aria-hidden="true">
            {agent.name === lead ? "Lead" : agent.name}
          </span>
        </button>
      ))}
      <button
        type="button"
        className="motion-toggle"
        onClick={() => setPaused(!paused)}
        aria-label={paused ? "Play animation" : "Pause animation"}
      >
        <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true">
          <path d={paused ? "M5 3 16 10 5 17Z" : "M5 4H8V16H5Z M12 4H15V16H12Z"} />
        </svg>
      </button>
    </div>
  );
}
