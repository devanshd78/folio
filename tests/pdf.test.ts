import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseFile, chunkPages } from "../server/ingest.ts";
import { retrieve, respond } from "../server/rag.ts";

test("real PDF extraction preserves the cited page, table rows and replacement data", async () => {
  const prior = process.env.OLLAMA_URL;
  delete process.env.OLLAMA_URL;
  try {
    for (const [v, days] of [
      [1, 14],
      [2, 30],
    ]) {
      const filename = "Fieldwork-handbook-v" + v + ".pdf";
      const file = await parseFile(
        filename,
        await readFile("examples/" + filename),
      );
      assert.equal(file.pages, 2);
      const evidence = file.chunks.map((c) => ({
        ...c,
        docId: "guide",
        title: filename,
        version: v,
      }));
      const q = "What is the receipt deadline?";
      const result = await respond(q, retrieve(q, evidence), "");
      assert.equal(result.mode, "excerpt");
      assert.equal(result.claims[0].source.page, 2);
      assert.match(result.claims[0].text, new RegExp(days + " days"));
      const limit = "What is the nightly hotel limit for Pune?";
      const table = await respond(limit, retrieve(limit, evidence), "");
      assert.equal(table.mode, "excerpt");
      assert.equal(table.claims[0].source.page, 2);
      assert.match(table.claims[0].text, /^City\s+Nightly hotel limit\nPune\s+INR 3,500$/);
      assert.ok(table.claims[0].source.body.includes(table.claims[0].quote));
    }
  } finally {
    if (prior !== undefined) process.env.OLLAMA_URL = prior;
  }
});
test("index the end of a very long physical line", () => {
  const chunks = chunkPages(["A ".repeat(55000) + "last visible clause."]);
  assert.ok(chunks.at(-1)?.body.endsWith("last visible clause."));
});
