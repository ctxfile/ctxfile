"use client";

import { track } from "@/lib/analytics";

export function CheckoutLink({ plan, href }: { plan: "Pro" | "Sync"; href: string }) {
  return (
    <a className="tier-cta" href={href} rel="noopener" onClick={() => track("Pricing CTA", { plan })}>
      Get {plan} via Polar
    </a>
  );
}
