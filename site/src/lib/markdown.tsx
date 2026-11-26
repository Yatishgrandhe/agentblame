import { Fragment, type ReactNode } from "react";

// A small renderer for the Markdown subset agentblame's own report uses: ## and ### headings,
// paragraphs, pipe tables, bullet lists, horizontal rules, **bold**, _italic_, `code` and
// backslash escapes. It returns React nodes, so no HTML is ever injected.

type Align = "left" | "right";

// Finds the next unescaped occurrence of `token` at or after `from`.
function findClose(src: string, token: string, from: number): number {
  for (let i = from; i <= src.length - token.length; i++) {
    if (src[i] === "\\") {
      i++;
      continue;
    }
    if (src.startsWith(token, i) && i > from) return i;
  }
  return -1;
}

export function inline(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      out.push(buf);
      buf = "";
    }
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i) {
        flush();
        out.push(<code key={out.length}>{src.slice(i + 1, end)}</code>);
        i = end + 1;
        continue;
      }
    }
    if (src.startsWith("**", i)) {
      const end = findClose(src, "**", i + 2);
      if (end > 0) {
        flush();
        out.push(<strong key={out.length}>{inline(src.slice(i + 2, end))}</strong>);
        i = end + 2;
        continue;
      }
    }
    if (c === "_") {
      const end = findClose(src, "_", i + 1);
      if (end > 0) {
        flush();
        out.push(<em key={out.length}>{inline(src.slice(i + 1, end))}</em>);
        i = end + 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out.map((node, k) => <Fragment key={k}>{node}</Fragment>);
}

const splitRow = (line: string): string[] =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());

const isSeparator = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(line.trim());

export function renderMarkdown(md: string): ReactNode {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const key = blocks.length;

    if (line.trim() === "") {
      i++;
      continue;
    }

    if (/^---+\s*$/.test(line)) {
      blocks.push(<hr key={key} />);
      i++;
      continue;
    }

    const heading = line.match(/^(#{2,3})\s+(.*)$/);
    if (heading) {
      const content = inline(heading[2]);
      blocks.push(heading[1] === "##" ? <h3 key={key}>{content}</h3> : <h4 key={key}>{content}</h4>);
      i++;
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const head = splitRow(line);
      const aligns: Align[] = splitRow(lines[i + 1]).map((c) => (c.endsWith(":") ? "right" : "left"));
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        body.push(splitRow(lines[i]));
        i++;
      }
      blocks.push(
        <table key={key}>
          <thead>
            <tr>
              {head.map((cell, c) => (
                <th key={c} scope="col" style={{ textAlign: aligns[c] ?? "left" }}>
                  {inline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c} style={{ textAlign: aligns[c] ?? "left" }}>
                    {inline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    if (/^-\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^-\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^-\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={key}>
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{2,3}\s|-\s|---+\s*$|\|)/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    if (para.length === 0) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push(<p key={key}>{inline(para.join(" "))}</p>);
  }

  return <>{blocks}</>;
}
