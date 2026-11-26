import Link from "next/link";
import { REPO_URL } from "@/site.config";
import { DOC_PAGES, hrefFor } from "./pages";
import styles from "./DocFooter.module.css";

// Bottom of every docs page: edit link and previous / next links.
export function DocFooter({ slug }: { slug: string }) {
  const index = DOC_PAGES.findIndex((p) => p.slug === slug);
  const prev = index > 0 ? DOC_PAGES[index - 1] : undefined;
  const next = index >= 0 && index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] : undefined;
  const sub = slug ? `${slug}/` : "";
  const editHref = `${REPO_URL}/edit/main/site/src/app/docs/${sub}page.tsx`;

  return (
    <footer className={styles.footer}>
      <nav aria-label="Previous and next pages" className={styles.pager}>
        {prev ? (
          <Link href={hrefFor(prev.slug)} className={styles.prev}>
            <span className={styles.dir}>Previous</span>
            <span className={styles.name}>{prev.title}</span>
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={hrefFor(next.slug)} className={styles.next}>
            <span className={styles.dir}>Next</span>
            <span className={styles.name}>{next.title}</span>
          </Link>
        ) : (
          <span />
        )}
      </nav>
      <p className={styles.edit}>
        <a href={editHref}>
          Edit this page on GitHub
        </a>
      </p>
    </footer>
  );
}
