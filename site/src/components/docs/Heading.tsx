import styles from "./docs.module.css";

// Section headings with an id anchor. The "#" link is revealed on hover or focus.
export function H2({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className={styles.heading}>
      {children}
      <a className={styles.anchor} href={`#${id}`} aria-label={`Link to ${children}`}>
        #
      </a>
    </h2>
  );
}
