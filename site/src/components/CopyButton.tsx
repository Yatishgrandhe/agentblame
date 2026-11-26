"use client";

import { useEffect, useRef, useState } from "react";
import btn from "./Button.module.css";

type Props = {
  text: string;
  label?: string;
  copiedLabel?: string;
  ariaLabel?: string;
  variant?: "filled" | "outline";
};

// Copies `text` exactly. The visible label flips to `copiedLabel` for two seconds and is announced politely.
export function CopyButton({
  text,
  label = "Copy",
  copiedLabel = "Copied",
  ariaLabel,
  variant = "outline",
}: Props) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function onClick() {
    try {
      await navigator.clipboard.writeText(text);
      window.clearTimeout(timer.current);
      setCopied(true);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      className={`${btn.base} ${variant === "filled" ? btn.filled : btn.outline}`}
      aria-label={ariaLabel}
      aria-live="polite"
      onClick={onClick}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
        {copied ? (
          <path d="M3 8.5l3 3 7-7" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M3.5 10.5v-7A1.5 1.5 0 0 1 5 2h5.5" />
          </>
        )}
      </svg>
      {copied ? copiedLabel : label}
    </button>
  );
}
