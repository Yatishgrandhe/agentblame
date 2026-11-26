import type { ReactNode } from "react";
import { DocsNav } from "@/components/docs/DocsNav";
import { OnThisPage } from "@/components/docs/OnThisPage";
import shell from "@/components/docs/docs.module.css";

// Renders inside the root layout (site nav and footer come from there).
// Mobile: a <details> menu, then the page. Wide: sidebar | page | on-this-page (>= 80em).
export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <main className={shell.shell}>
      <DocsNav />
      <div className={shell.content}>
        <article id="doc-body" className={shell.prose}>
          {children}
        </article>
      </div>
      <OnThisPage />
    </main>
  );
}
