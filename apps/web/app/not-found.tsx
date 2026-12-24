import Link from "next/link";
import { PageIntro } from "@/components/PageIntro";
import { SiteNav } from "@/components/SiteNav";
import { SiteFooter } from "@/components/SiteFooter";

export default function NotFound() {
  return (
    <>
      <SiteNav />
      <main className="wrap missing">
        <PageIntro label="404" title="Page not found" topic="thread">
          This link may have moved. <Link href="/">Return home</Link> or{" "}
          <Link href="/docs">browse the docs</Link> to find your next step.
        </PageIntro>
      </main>
      <SiteFooter />
    </>
  );
}
