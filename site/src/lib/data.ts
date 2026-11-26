import { readFile } from "node:fs/promises";
import path from "node:path";

// Static files under src/data, read once and cached by Cache Components.
export async function readDataText(name: string): Promise<string> {
  "use cache";
  return readFile(path.join(process.cwd(), "src", "data", name), "utf8");
}
