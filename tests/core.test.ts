import test from "node:test";
import assert from "node:assert/strict";
import { Store, type Evidence } from "../server/store.ts";
import { chunkPages, parseFile } from "../server/ingest.ts";
import { respond, retrieve, validateClaims } from "../server/rag.ts";
import { isLibraryOverviewRequest, isOverviewRequest, summarize, summarizeLibrary } from "../server/summary.ts";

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
test("model choices only select complete evidence and never introduce new claims", () => {
  const passage: Evidence = {
    page: 3,
    body: "Meals cost 500 rupees.",
    version: 1,
    title: "Guide",
    docId: "a",
  };
  assert.deepEqual(retrieve("What is the launch date?", [passage]), []);
  assert.equal(retrieve("What do meals cost?", [passage])[0], passage);
  const row = { source: 1, unit: 1 };
  const claims = validateClaims([row], [passage], "What do meals cost?");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].text, passage.body);
  for (const bad of [
    { ...row, source: 2 },
    { ...row, unit: 2 },
    { ...row, answer: "Meals do not cost 500 rupees." },
    { ...row, quote: "Meals are free." },
  ])
    assert.deepEqual(validateClaims([bad], [passage]), []);
  assert.deepEqual(validateClaims([row], [passage], "What is the rental price?"), []);
  const wrapped = { ...passage, body: "Parking is not\nallowed on Sundays." };
  assert.equal(validateClaims([row], [wrapped])[0].text, wrapped.body);
});

test("long Markdown tables retain headers and distinguish the requested entity", async () => {
  const header = "| Site | Parking rate |",
    lines = Array.from({ length: 160 }, (_, i) => `| Depot ${i} | EUR ${i + 5} |`);
  const file = await parseFile("parking.md", Buffer.from([header, "| --- | --- |", ...lines].join("\n")));
  assert.ok(file.chunks.length > 1);
  for (const chunk of file.chunks) assert.ok(chunk.body.startsWith(header + "\n"));
  const evidence = file.chunks.map((p) => ({ ...p, docId: "rates", title: "Rates", version: 1 }));
  const last = evidence.at(-1)!;
  const selection = [{ source: 1, unit: last.body.split("\n").length - 1 }];
  const hits = validateClaims(selection, [last], "What is the parking rate for Depot 159?");
  assert.equal(hits[0].text, header + "\n" + lines.at(-1));
  assert.deepEqual(validateClaims(selection, [last], "What is the parking rate for Depot 999?"), []);
});

test("the selected row or sentence must support the requested entity and qualifiers", () => {
  const source: Evidence = {
    docId: "travel", version: 3, page: 2, title: "Travel",
    body: "City    Nightly hotel limit\nDelhi    INR 4,500\nPune    INR 3,500",
  };
  const selection = [{ source: 1, unit: 2 }];
  const question = "What is the nightly hotel limit for Delhi?";
  assert.deepEqual(validateClaims(selection, [source], question), []);
  assert.deepEqual(validateClaims(selection, [source], question.replace("Delhi", "Mumbai")), []);
  assert.match(validateClaims(selection, [source], question.replace("Delhi", "Pune"))[0].quote, /3,500/);
  const prose = { ...source, body: "The Hyderabad contractor lodging allowance is INR 2,000." };
  for (const q of [
    "What is the pune contractor lodging allowance?",
    "What is the Hyderabad contractor lodging allowance after termination?",
  ]) {
    assert.deepEqual(validateClaims([{ source: 1, unit: 1 }], [prose], q), []);
  }
  const terms = { ...source, body: "The deadline to send receipts is Friday." };
  assert.equal(validateClaims([{ source: 1, unit: 1 }], [terms],
    "What is the stated due date for sending receipts?")[0].text, terms.body);
});

test("remote model configuration never receives evidence and weak matches abstain", async (t) => {
  const prior = process.env.OLLAMA_URL;
  process.env.OLLAMA_URL = "https://inference.example.test";
  t.after(() => {
    if (prior === undefined) delete process.env.OLLAMA_URL;
    else process.env.OLLAMA_URL = prior;
  });
  const outbound = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected outbound call"); });
  const source = { docId: "x", version: 1, page: 1, title: "Terms", body: "Delivery takes ten days." };
  const weak = await respond("What is the delivery insurance premium?", [source], "");
  assert.deepEqual(weak, { mode: "abstain", claims: [] });
  const conflict = await respond("How many days for delivery?", [
    source, { ...source, docId: "y", body: "Delivery takes twenty days." },
  ], "");
  assert.equal(conflict.mode, "passages");
  assert.equal(conflict.claims.length, 2);
  assert.equal(outbound.mock.callCount(), 0);
});

test("table wording, morphology, follow-up noise, wrapped tables, and multi-unit claims", async () => {
  const table: Evidence = {
    docId: "travel", version: 1, page: 2, title: "Travel",
    body: "City    Nightly hotel limit\nDelhi    INR 4,500\nPune    INR 3,500",
  };
  const delhiRow = [{ source: 1, unit: 1 }];
  for (const q of [
    "What is the listed nightly hotel limit for Delhi?",
    "What is the hotel limit per night for Delhi?",
    "What are the hotel limits in Delhi?",
    "Also what is the nightly hotel limit for Delhi?",
  ]) {
    assert.match(validateClaims(delhiRow, [table], q)[0].quote, /Delhi\s+INR 4,500/);
  }
  assert.deepEqual(validateClaims(delhiRow, [table], "What is the listed nightly hotel limit for Mumbai?"), []);

  const pipeTable = await parseFile("rates.md", Buffer.from([
    "| City | Notes | Limit |",
    "| :--- | :--- | :--- |",
    "| Delhi | | INR 4,500 |",
    "| Pune | Metro | INR 3,500 |",
  ].join("\n")));
  assert.equal(pipeTable.chunks.length, 1);
  assert.match(pipeTable.chunks[0].body, /\| Pune \| Metro \| INR 3,500 \|/);

  const wrappedTable = chunkPages([[
    "City      Rule                   Limit",
    "Delhi     Approved hotels        INR 4,500",
    "          with original receipt",
    "Pune      Approved hotels        INR 3,500",
  ].join("\n")]);
  assert.equal(wrappedTable.length, 1);
  const evidence = { ...wrappedTable[0], docId: "w", title: "W", version: 1 };
  assert.match(validateClaims([{ source: 1, unit: 2 }], [evidence], "What is the hotel limit for Pune?")[0].quote, /Pune/);

  const twoSentences: Evidence = {
    docId: "reloc", version: 1, page: 1, title: "Relocation",
    body: "Relocation Stipend.\nThe maximum allowance is $5,000.",
  };
  const combined = validateClaims([{ source: 1, unit: 1 }, { source: 1, unit: 2 }], [twoSentences], "What is the maximum relocation stipend?");
  assert.equal(combined.length, 2);
  assert.deepEqual(
    validateClaims(
      [{ source: 1, unit: 1 }, { source: 2, unit: 1 }],
      [twoSentences, { ...twoSentences, docId: "other", body: "Travel meals limit." }],
      "What is the relocation meal limit?",
    ),
    [],
  );
});

test("overview intent detection and long-sentence / multi-doc summaries", () => {
  assert.equal(isOverviewRequest("What is inside this document?"), true);
  assert.equal(isOverviewRequest("What does this contract cover?"), true);
  assert.equal(isLibraryOverviewRequest("Summarize my documents"), true);
  assert.equal(isLibraryOverviewRequest("Summarize this document"), false);
  assert.equal(isOverviewRequest("What does this document say about deadlines?"), false);

  const longClause = "Termination Notice.\n" +
    "Either party may terminate this service agreement for convenience by providing at least sixty calendar days advance written notice to the other party specifying the effective date, provided all undisputed invoices for delivered milestones prior to that termination notice date remain payable in full within thirty days under standard billing terms and conditions of this contract.";
  const docA: Evidence = { docId: "a", title: "Contract.pdf", version: 1, page: 1, body: longClause };
  const docB: Evidence = { docId: "b", title: "Policy.pdf", version: 1, page: 1, body: "Scope\nAll travel expenses require itemized receipts within 14 days." };
  const single = summarize([docA]);
  assert.equal(single.mode, "summary");
  assert.match(single.claims[0].quote, /sixty calendar days/);
  const lib = summarizeLibrary([docA, docB]);
  assert.equal(lib.mode, "summary");
  assert.equal(new Set(lib.claims.map((c) => c.source.docId)).size, 2);
});
