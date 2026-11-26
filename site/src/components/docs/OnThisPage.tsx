"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import styles from "./OnThisPage.module.css";

type Item = { id: string; text: string };

// Built from the h2 headings inside #doc-body. Re-read on every route change.
export function OnThisPage() {
  const pathname = usePathname();
  const [items, setItems] = useState<Item[]>([]);

  useEffect(() => {
    // Read after the new page has painted, so the list matches the current route.
    const frame = window.requestAnimationFrame(() => {
      const headings = document.querySelectorAll<HTMLHeadingElement>("#doc-body h2[id]");
      const next: Item[] = [];
      headings.forEach((h) => {
        const clone = h.cloneNode(true) as HTMLElement;
        clone.querySelectorAll("a").forEach((a) => a.remove());
        next.push({ id: h.id, text: (clone.textContent ?? "").trim() });
      });
      setItems(next);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pathname]);

  if (items.length === 0) return null;

  return (
    <nav className={styles.toc} aria-label="On this page">
      <p className={styles.title}>On this page</p>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.id}>
            <a href={`#${item.id}`} className={styles.link}>
              {item.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
