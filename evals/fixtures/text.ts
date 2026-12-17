import type { FixtureFile } from "../lib/types";

export function makeText(filename: string, body: string, mimeType = "text/plain"): FixtureFile {
  return { filename, mimeType, bytes: new TextEncoder().encode(body) };
}
