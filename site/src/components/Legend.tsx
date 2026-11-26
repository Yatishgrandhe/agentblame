import styles from "./Legend.module.css";

// Four role swatches. Each one has a text label, so color is never the only cue.
const items = [
  { label: "Agent", swatch: "bg-ai" },
  { label: "Agent, then edited", swatch: "bg-modified" },
  { label: "Human", swatch: "bg-human" },
  { label: "Before transcripts", swatch: "bg-unknown" },
];

export function Legend() {
  return (
    <ul className={styles.legend} aria-label="Color legend">
      {items.map((item) => (
        <li key={item.label} className={styles.item}>
          <span className={`${styles.swatch} ${item.swatch}`} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
