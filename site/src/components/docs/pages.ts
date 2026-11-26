// Single source of truth for the docs sidebar, prev/next links and edit links.
export type DocPage = {
  /** Path segment under /docs. The quickstart is the index page, so it is "". */
  slug: string;
  title: string;
  group: "Get started" | "Concepts" | "Teams" | "Project";
};

export const DOC_PAGES: DocPage[] = [
  { slug: "", title: "Quickstart", group: "Get started" },
  { slug: "commands", title: "Commands", group: "Get started" },
  { slug: "how-it-works", title: "How it works", group: "Concepts" },
  { slug: "accuracy", title: "Accuracy", group: "Concepts" },
  { slug: "privacy", title: "Privacy", group: "Concepts" },
  { slug: "teams", title: "Git notes & CI", group: "Teams" },
  { slug: "changelog", title: "Changelog", group: "Project" },
];

export const DOC_GROUPS = ["Get started", "Concepts", "Teams", "Project"] as const;

export function hrefFor(slug: string): string {
  return slug ? `/docs/${slug}` : "/docs";
}

export function pageTitle(slug: string): string {
  return DOC_PAGES.find((p) => p.slug === slug)?.title ?? "Docs";
}
