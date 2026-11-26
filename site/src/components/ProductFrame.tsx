"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { agentSharePercent, resolveTotals } from "@/lib/city";
import type { BenchData, BlameRow, CityData, FilesIndex, Labels } from "@/types/city";
import { AccuracyView } from "./AccuracyView";
import { BlameView } from "./BlameView";
import { CodeCity } from "./CodeCity";
import { Inspector } from "./Inspector";
import { Legend } from "./Legend";
import styles from "./ProductFrame.module.css";

// The auto-tour walks the largest files, one every TOUR_MS. It stops for good on the first interaction.
const TOUR_TOP = 8;
const TOUR_MS = 3500;

type View = "repo" | "blame" | "accuracy";
const VIEWS: { id: View; label: string }[] = [
  { id: "repo", label: "Repo" },
  { id: "blame", label: "Blame" },
  { id: "accuracy", label: "Accuracy" },
];

type Props = {
  data: CityData;
  details: FilesIndex;
  blame: BlameRow[];
  labels: Labels;
  bench: BenchData;
};

export function ProductFrame({ data, details, blame, labels, bench }: Props) {
  const uid = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [view, setView] = useState<View>("repo");
  const [touring, setTouring] = useState(true);

  // Indices of the largest files, biggest first. The tour cycles through these.
  const top = useMemo(
    () =>
      data.files
        .map((_, i) => i)
        .sort((a, b) => data.files[b].lines - data.files[a].lines)
        .slice(0, TOUR_TOP),
    [data],
  );
  // Starts on the largest file, so reduced-motion visitors see a real inspector without any tour.
  const [focus, setFocus] = useState<number | null>(top[0] ?? null);

  // Any interaction ends the tour for the rest of the visit. Nothing sets it back to true.
  const stopTour = () => setTouring(false);

  useEffect(() => {
    if (!touring) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let step = 0;
    const id = window.setInterval(() => {
      step = (step + 1) % top.length;
      setFocus(top[step]);
    }, TOUR_MS);
    return () => window.clearInterval(id);
  }, [touring, top]);

  function selectView(next: View) {
    stopTour();
    setView(next);
  }

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const n = VIEWS.length;
    const current = tabs.current.indexOf(e.target as HTMLButtonElement);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (current + 1) % n;
    else if (e.key === "ArrowLeft") next = (current - 1 + n) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next === null) return;
    e.preventDefault();
    stopTour();
    setView(VIEWS[next].id);
    tabs.current[next]?.focus();
  }

  const file = focus !== null ? data.files[focus] : undefined;
  const detail = file ? details.files[file.path] : undefined;
  const share = agentSharePercent(resolveTotals(data)).toFixed(1);

  return (
    <section className={styles.section} aria-label="Product preview">
      <div className="container">
        <div className={styles.frame}>
          <div className={styles.bar}>
            <p className={styles.crumb}>
              <span className="mono">~/agentblame</span>
              <span className={`mono ${styles.cmd}`}>agentblame map</span>
            </p>
            <div role="tablist" aria-label="Product views" className={styles.tabs} onKeyDown={onTabKeyDown}>
              {VIEWS.map((v, i) => {
                const selected = view === v.id;
                return (
                  <button
                    key={v.id}
                    ref={(el) => {
                      tabs.current[i] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`${uid}-tab-${v.id}`}
                    aria-selected={selected}
                    aria-controls={`${uid}-${v.id}`}
                    tabIndex={selected ? 0 : -1}
                    className={styles.tab}
                    onClick={() => selectView(v.id)}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.body}>
            <div
              role="tabpanel"
              id={`${uid}-repo`}
              aria-labelledby={`${uid}-tab-repo`}
              hidden={view !== "repo"}
              className={styles.panel}
            >
              <div className={styles.repo}>
                <div className={styles.cell}>
                  <div className={styles.canvasWrap}>
                    <CodeCity
                      data={data}
                      focus={focus}
                      onFocusChange={setFocus}
                      onInteract={stopTour}
                      autoRotate
                      label={`${data.repo} as a 3D city. Hover or click a tower to inspect its file.`}
                    />
                  </div>
                  <div className={styles.chips}>
                    <Legend />
                    <p className={styles.caption}>This repository, rendered by agentblame. {share}% agent-written.</p>
                  </div>
                </div>
                {file ? (
                  <Inspector file={file} detail={detail} />
                ) : (
                  <aside className={styles.inspector} aria-label="File inspector" />
                )}
              </div>
            </div>

            <div
              role="tabpanel"
              id={`${uid}-blame`}
              aria-labelledby={`${uid}-tab-blame`}
              hidden={view !== "blame"}
              className={styles.panel}
            >
              <BlameView rows={blame} labels={labels} />
            </div>

            <div
              role="tabpanel"
              id={`${uid}-accuracy`}
              aria-labelledby={`${uid}-tab-accuracy`}
              hidden={view !== "accuracy"}
              className={styles.panel}
            >
              <AccuracyView bench={bench} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
