"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { CopyButton } from "@/components/CopyButton";
import styles from "./InstallBlock.module.css";

const INSTALL_TABS = [
  { id: "npx", label: "npx", command: "npx agentblame src/app.ts" },
  { id: "npm", label: "npm", command: "npm i -g agentblame && agentblame src/app.ts" },
  { id: "pnpm", label: "pnpm", command: "pnpm dlx agentblame src/app.ts" },
] as const;

type Props = { id?: string };

// A tablist of install commands. Arrow keys, Home and End move between tabs. The copy button copies the
// command without the decorative "$" prompt.
export function InstallBlock({ id }: Props) {
  const uid = useId();
  const [index, setIndex] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const tab = INSTALL_TABS[index];

  function select(next: number) {
    setIndex(next);
    tabs.current[next]?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const n = INSTALL_TABS.length;
    const current = tabs.current.indexOf(e.target as HTMLButtonElement);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (current + 1) % n;
    else if (e.key === "ArrowLeft") next = (current - 1 + n) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next === null) return;
    e.preventDefault();
    select(next);
  }

  return (
    <div id={id} className={styles.box}>
      <div role="tablist" aria-label="Package manager" className={styles.tabs} onKeyDown={onKeyDown}>
        {INSTALL_TABS.map((t, i) => {
          const selected = i === index;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`${uid}-panel`}
              tabIndex={selected ? 0 : -1}
              className={styles.tab}
              onClick={() => setIndex(i)}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`${uid}-panel`}
        aria-labelledby={`${uid}-tab-${tab.id}`}
        className={styles.body}
      >
        <code className={`mono ${styles.command}`}>
          <span className={styles.prompt} aria-hidden="true">
            ${" "}
          </span>
          {tab.command}
        </code>
        <CopyButton text={tab.command} label="Copy" copiedLabel="Copied" />
      </div>
    </div>
  );
}
