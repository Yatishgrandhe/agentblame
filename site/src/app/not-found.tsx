import Link from "next/link";
import styles from "./not-found.module.css";

export default function NotFound() {
  return (
    <main className={`container ${styles.main}`}>
      <h1>Nothing here.</h1>
      <p>
        <Link href="/">Go to the homepage</Link>
      </p>
    </main>
  );
}
