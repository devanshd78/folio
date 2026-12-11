import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = dirname(
  createRequire(import.meta.url).resolve("pdfjs-dist/package.json"),
);
async function extract() {
  const blocks: Buffer[] = [];
  for await (const block of process.stdin) blocks.push(Buffer.from(block));
  const task = getDocument({
    data: new Uint8Array(Buffer.concat(blocks)),
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: join(root, "cmaps") + "/",
    cMapPacked: true,
    standardFontDataUrl: join(root, "standard_fonts") + "/",
  });
  const doc = await task.promise;
  try {
    if (doc.numPages > 500) throw Error("Page limit");
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const { items } = await page.getTextContent();
      const fragments = items
        .filter((i): i is TextItem => "str" in i && !!i.str.trim())
        .sort((a, b) => b.transform[5] - a.transform[5]);
      const itemHeight = (item: TextItem) =>
        item.height > 0
          ? item.height
          : Math.hypot(item.transform[2], item.transform[3]) ||
            Math.hypot(item.transform[0], item.transform[1]) ||
            10;
      const rows: TextItem[][] = [];
      for (const item of fragments) {
        const row = rows.at(-1);
        if (
          row &&
          Math.abs(row[0].transform[5] - item.transform[5]) <=
            Math.max(1, Math.min(3, itemHeight(item) * 0.25))
        )
          row.push(item);
        else rows.push([item]);
      }
      const body = rows
        .map((row) => {
          row.sort((a, b) => a.transform[4] - b.transform[4]);
          return row
            .map((item, i) => {
              if (!i) return item.str;
              const last = row[i - 1],
                h = Math.max(itemHeight(item), itemHeight(last)),
                gap = item.transform[4] - last.transform[4] - last.width;
              const space =
                gap > h ? "    " : gap > h * 0.1 ? " " : "";
              return space + item.str;
            })
            .join("");
        })
        .join("\n");
      length += body.length;
      if (length > 1500000) throw Error("Text limit");
      pages.push(body);
      page.cleanup();
    }
    process.stdout.write(JSON.stringify(pages));
  } finally {
    await task.destroy();
  }
}
extract().catch(() => {
  process.exitCode = 1;
});

