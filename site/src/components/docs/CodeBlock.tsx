"use client";

import { useRef, useState } from "react";
import styles from "./CodeBlock.module.css";

type Props = {
  /** Language label shown in the header, for example "bash" or "ts". */
  lang: string;
  /** Exact text that the copy button puts on the clipboard. */
  code: string;
};

export function CodeBlock({ lang, code }: Props) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);

  async function onCopy() {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  }

  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy";

  return (
    <div className={styles.block}>
      <div className={styles.bar}>
        <span className={styles.lang}>{lang}</span>
        <button type="button" className={styles.copy} onClick={onCopy} aria-label="Copy code">
          {label}
        </button>
        <span className={styles.live} aria-live="polite">
          {state === "copied" ? "Code copied to clipboard" : ""}
        </span>
      </div>
      <pre className={styles.pre} tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
