"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DOC_GROUPS, DOC_PAGES, hrefFor } from "./pages";
import styles from "./DocsNav.module.css";

// Sidebar on wide screens; a <details> disclosure at the top on narrow screens.
// Both render the same list. CSS shows only one of them.
export function DocsNav() {
  const pathname = usePathname();
  const current = DOC_PAGES.find((p) => hrefFor(p.slug) === pathname);
  const currentTitle = current ? current.title : "Docs";

  const list = (
    <nav aria-label="Docs pages">
      {DOC_GROUPS.map((group) => (
        <div key={group} className={styles.group}>
          <p className={styles.groupTitle}>{group}</p>
          <ul className={styles.list}>
            {DOC_PAGES.filter((p) => p.group === group).map((p) => {
              const href = hrefFor(p.slug);
              const isCurrent = href === pathname;
              return (
                <li key={p.slug || "index"}>
                  <Link
                    href={href}
                    className={styles.link}
                    aria-current={isCurrent ? "page" : undefined}
                  >
                    {p.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <>
      <details className={styles.mobile}>
        <summary>
          Docs menu: <span className={styles.summaryCurrent}>{currentTitle}</span>
        </summary>
        <div className={styles.mobileBody}>{list}</div>
      </details>
      <div className={styles.sidebar}>{list}</div>
    </>
  );
}

