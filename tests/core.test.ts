import test from "node:test";
import assert from "node:assert/strict";
import { Store, type Evidence } from "../server/store.ts";
import { chunkPages, parseFile } from "../server/ingest.ts";
import { retrieve, validateClaims } from "../server/rag.ts";

test("tenant boundaries, version preconditions and cascading deletion", () => {
  const s = new Store(":memory:");
  const a = s.register("a@example.org", "hash"),
    b = s.register("b@example.org", "hash");
  const id = s.save(a, "handbook.txt", 1, [
    { page: 1, body: "Meals cost 500 rupees." },
  ]);
  assert.deepEqual(s.passages(b, id), []);
  assert.throws(() => s.remove(b, id, 1));
  assert.equal(s.revision(b), 0);
  s.save(a, "revision.txt", 1, [{ page: 1, body: "Meals cost 700 rupees." }], {
    id,
    version: 1,
  });
  assert.throws(() => s.save(a, "late.txt", 1, [], { id, version: 1 }));
  assert.equal(s.list(a)[0].version, 2);
  assert.deepEqual(
    s.passages(a).map((x) => x.body),
    ["Meals cost 700 rupees."],
  );
  assert.throws(() => s.remove(a, id, 1));
  s.remove(a, id, 2);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM chunks").get()!.n, 0);
  s.db.close();
});
test("layout cells retain spacing and physical page boundaries", () => {
  const rows = chunkPages([
    "Overview",
    "City      Nightly limit\nDelhi     INR 4,500\nPune      INR 3,500",
  ]);
  assert.match(rows[1].body, /Delhi     INR 4,500/);
  assert.equal(rows[1].page, 2);
  const long = chunkPages(["One short line.\n".repeat(900), "Final page."]);
  assert.ok(long.length > 4);
  assert.equal(long.at(-1)?.page, 2);
});
test("invalid, blank and binary uploads fail explicitly", async () => {
  await assert.rejects(parseFile("scan.pdf", Buffer.from("not pdf")));
  await assert.rejects(parseFile("empty.md", Buffer.from("   ")));
  await assert.rejects(parseFile("wrong.txt", Buffer.from([0xff, 0xfe])));
});
test("retrieval can abstain, citations must match verbatim including numbers", () => {
  const passage: Evidence = {
    page: 3,
    body: "Meals cost 500 rupees.",
    version: 1,
    title: "Guide",
    docId: "a",
  };
  assert.deepEqual(retrieve("What is the launch date?", [passage]), []);
  assert.equal(retrieve("What do meals cost?", [passage])[0], passage);
  const row = {
    answer: "Meals cost 500 rupees.",
    source: 1,
    quote: passage.body,
  };
  assert.equal(validateClaims([row], [passage]).length, 1);
  for (const bad of [
    { ...row, source: 2 },
    { ...row, answer: "Meals cost 50 rupees." },
    { ...row, quote: "Meals are free." },
  ])
    assert.deepEqual(validateClaims([bad], [passage]), []);
});
