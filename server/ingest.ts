import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extname } from "node:path";
import { Problem, type Passage } from "./store.ts";
import { isHeader, isDivider, tableCells } from "./table.ts";

function readPdf(bytes: Buffer): Promise<string[]> {
  if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-")))
    throw new Problem(422, "This file does not contain a PDF header.");
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [
        "--max-old-space-size=256",
        "--experimental-strip-types",
        fileURLToPath(new URL("./pdf-worker.ts", import.meta.url)),
      ],
      {
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    const blocks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => proc.kill("SIGKILL"), 25000);
    proc.stdout.on("data", (block: Buffer) => {
      size += block.length;
      if (size > 3000000) proc.kill("SIGKILL");
      else blocks.push(block);
    });
    proc.on("error", () => {
      clearTimeout(timer);
      reject(new Problem(503, "The PDF reader could not start."));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0)
        reject(
          new Problem(
            422,
            "The PDF is locked, damaged, or exceeds the extraction limit.",
          ),
        );
      else {
        try {
          resolve(JSON.parse(Buffer.concat(blocks).toString("utf8")));
        } catch {
          reject(
            new Problem(422, "The PDF reader returned an unreadable page."),
          );
        }
      }
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(bytes);
  });
}

export function chunkPages(pages: string[]): Passage[] {
  const chunks: Passage[] = [];
  pages.forEach((page, index) => {
    let buffer: string[] = [],
      length = 0;
    const flush = () => {
      const body = buffer.join("\n").trim();
      if (body) chunks.push({ page: index + 1, body });
      buffer = [];
      length = 0;
    };
    const lines = page.split(/\r?\n/).map((line) => line.trimEnd());
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const columns = isHeader(line) ? tableCells(line)!.length : 0;
      let row = i + 1;
      if (columns && row < lines.length && isDivider(lines[row])) row++;
      if (columns && row < lines.length && tableCells(lines[row])?.length === columns) {
        flush();
        // Keep column labels on each chunk of a long, regular table. Never
        // infer labels across a page break or across a ragged row.
        while (row < lines.length && tableCells(lines[row])?.length === columns) {
          let entry = lines[row];
          let next = row + 1;
          while (
            next < lines.length &&
            next - row <= 2 &&
            /^\s{4,}\S/.test(lines[next]) &&
            !isHeader(lines[next]) &&
            !tableCells(lines[next])
          ) {
            next++;
          }
          if (
            next > row + 1 &&
            next < lines.length &&
            tableCells(lines[next])?.length === columns
          ) {
            const joined = [entry, ...lines.slice(row + 1, next).map((s) => s.trim())].join(" ");
            if (joined.length <= 900) {
              entry = joined;
              row = next - 1;
            }
          }
          if (length + entry.length > 1400) flush();
          if (!buffer.length) {
            buffer.push(line);
            length = line.length + 1;
          }
          buffer.push(entry);
          length += entry.length + 1;
          row++;
        }
        flush();
        i = row - 1;
        continue;
      }
      // Physical lines retain table spacing. Split unusually long paragraphs at word boundaries.
      for (const part of line.match(/.{1,600}(?:\s+|$)|.{1,600}/gu) ?? [""]) {
        if (length + part.length > 1400 && buffer.length) {
          const overlap = buffer.filter((x) => x.trim()).slice(-1);
          flush();
          buffer = overlap;
          length = buffer.join("").length;
        }
        buffer.push(part);
        length += part.length + 1;
      }
    }
    flush();
  });
  return chunks;
}
export async function parseFile(name: string, bytes: Buffer) {
  const ext = extname(name).toLowerCase();
  if (![".pdf", ".txt", ".md"].includes(ext))
    throw new Problem(415, "Choose a PDF, TXT or Markdown file.");
  let pages: string[];
  if (ext === ".pdf") pages = await readPdf(bytes);
  else {
    try {
      pages = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .split("\f");
    } catch {
      throw new Problem(422, "Text documents must use UTF-8.");
    }
    if (pages.some((p) => p.includes("\u0000")))
      throw new Problem(422, "Choose a text document.");
  }

  if (pages.length > 500 || pages.reduce((n, p) => n + p.length, 0) > 1500000)
    throw new Problem(
      422,
      "Use files under 500 pages and 1.5 million extracted characters.",
    );
  const chunks = chunkPages(pages);
  if (!chunks.length)
    throw new Problem(
      422,
      "No selectable text found. Run OCR on scanned pages before uploading.",
    );
  return { pages: pages.length, chunks };
}
