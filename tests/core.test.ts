import test from "node:test";
import assert from "node:assert/strict";
import { Store, type Evidence } from "../server/store.ts";
import { chunkPages, parseFile } from "../server/ingest.ts";
import { respond, retrieve, validateClaims, validateGeneratedAnswer } from "../server/rag.ts";
import { isLibraryOverviewRequest, isOverviewRequest, summarize, summarizeLibrary } from "../server/summary.ts";
import { isHeader } from "../server/table.ts";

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

test("plain-language paraphrases, contract clauses, and header context pass while missing entities/qualifiers fail", () => {
  const handbook: Evidence[] = [
    { docId: "h", title: "Fieldwork-handbook-v1.pdf", version: 1, page: 1, body: "Fieldwork handbook\nTravel and reimbursement\nThis handbook applies to approved research travel." },
    { docId: "h", title: "Fieldwork-handbook-v1.pdf", version: 1, page: 2, body: "Expense claims\nThe receipt deadline is 14 days after purchase." },
    { docId: "h", title: "Fieldwork-handbook-v1.pdf", version: 1, page: 2, body: "City    Nightly hotel limit\nDelhi    INR 4,500\nPune    INR 3,500" },
  ];
  assert.match(
    validateClaims([{ source: 2, unit: 1 }], handbook, "When do I need to submit my receipts?")[0].quote,
    /14 days/,
  );
  assert.match(
    validateClaims([{ source: 2, unit: 1 }], handbook, "How soon after buying something must receipts be turned in?")[0].quote,
    /14 days/,
  );
  assert.match(
    validateClaims([{ source: 3, unit: 1 }], handbook, "What is the maximum hotel rate in Delhi?")[0].quote,
    /4,500/,
  );
  assert.match(
    validateClaims([{ source: 3, unit: 1 }], handbook, "How much can I spend on a hotel in Delhi?")[0].quote,
    /4,500/,
  );
  assert.deepEqual(
    validateClaims([{ source: 3, unit: 1 }], handbook, "What is the hotel limit for Mumbai?"),
    [],
  );

  const contract: Evidence[] = [{
    docId: "c", title: "vendor-agreement.md", version: 1, page: 1,
    body: [
      "# Software Services Agreement",
      "## Payment Terms",
      "Client shall pay all undisputed invoices within thirty (30) days of receipt.",
      "Late balances accrue interest at 1.5% per month.",
      "## Termination",
      "Either party may terminate this agreement for convenience with 60 days prior written notice.",
      "Upon termination, Provider will return or destroy all Customer confidential data within 10 business days.",
      "## Liability",
      "Total aggregate liability under this contract shall not exceed fees paid in the preceding 12 months.",
    ].join("\n"),
  }];
  assert.match(validateClaims([{ source: 1, unit: 1 }], contract, "How long do I have to pay an invoice?")[0].quote, /thirty \(30\) days/);
  assert.match(validateClaims([{ source: 1, unit: 2 }], contract, "What is the penalty for late payment?")[0].quote, /1\.5% per month/);
  assert.match(validateClaims([{ source: 1, unit: 3 }], contract, "How much notice is needed to cancel the contract?")[0].quote, /60 days/);
  assert.match(validateClaims([{ source: 1, unit: 4 }], contract, "What happens to customer data when the contract ends?")[0].quote, /10 business days/);
  assert.match(validateClaims([{ source: 1, unit: 5 }], contract, "What is the liability cap?")[0].quote, /12 months/);
  assert.deepEqual(validateClaims([{ source: 1, unit: 1 }], contract, "Who is the CEO of the company?"), []);
});

test("meta-questions (name, email, phone, degree, employer) and non-table key-value skill rows", async () => {
  assert.equal(isHeader("Languages    TypeScript/JavaScript, Python, Java, C/C++, SQL"), false);
  const resumeText = [
    "Devansh Dubey",
    "Full-Stack Software Engineer | Web, Mobile & AI",
    "Vrindavan, UP   +91 63960 39675   devanshd78@gmail.com   LinkedIn",
    "Technical Skills",
    "Languages    TypeScript/JavaScript, Python, Java, C/C++, SQL",
    "Databases    MongoDB, MySQL, Redis, Mongoose",
    "Experience",
    "Meru Land Pvt. Ltd.    Mar 2025 - Dec 2026",
    "Full Stack Web Developer",
    "Cosmotech AI    Sep 2023 - Nov 2024",
    "Frontend Developer",
    "Built an interactive LLaMA-based AI assistant prototype.",
    "Education",
    "Sharda University    Jul 2020 - May 2024",
    "B.Tech. in Computer Science and Engineering, AI & ML",
    "CGPA: 7.99",
  ].join("\n");
  const prior = process.env.OLLAMA_URL;
  delete process.env.OLLAMA_URL;
  try {
    const parsed = await parseFile("resume.txt", Buffer.from(resumeText));
    const ev: Evidence[] = parsed.chunks.map((c, idx) => ({ ...c, seq: idx + 1, docId: "d", title: "resume.txt", version: 1 }));
    assert.equal(ev.length, 1);
    for (const [q, expected] of [
      ["What is name", /Devansh Dubey/],
      ["What is his name?", /Devansh Dubey/],
      ["What is his email?", /devanshd78@gmail\.com/],
      ["What is his phone number?", /\+91 63960 39675/],
      ["What is his degree?", /B\.Tech\./],
      ["What is his CGPA?", /7\.99/],
      ["What databases does he know?", /MongoDB, MySQL, Redis, Mongoose/],
      ["What databases does Devansh know?", /MongoDB, MySQL, Redis, Mongoose/],
      ["What companies did he work at?", /Meru Land Pvt\. Ltd\./],
      ["What did he build at Cosmotech?", /LLaMA-based AI assistant|Next\.js HRIS/],
    ] as const) {
      const res = await respond(q, retrieve(q, ev), "");
      assert.ok(res.mode === "excerpt" || res.mode === "passages", `Expected answer/excerpt for "${q}", got ${res.mode}`);
      assert.match(res.claims.map((c) => c.quote).join("\n"), expected);
    }
    const standaloneSkills: Evidence = {
      docId: "s", title: "skills.pdf", version: 1, page: 1,
      body: "Languages    TypeScript\nDatabases    MongoDB, MySQL, Redis, Mongoose",
    };
    const dbRes = await respond("What databases does he know?", [standaloneSkills], "");
    assert.equal(dbRes.mode, "excerpt");
    assert.match(dbRes.claims[0].quote, /MongoDB/);
    const noPhone = await respond("What is Casey's phone number?", [{
      docId: "c", title: "casey.pdf", version: 1, page: 1,
      body: "Casey Vale\nService Designer\nProfile\nCasey designs accessible public transit tools.",
    }], "");
    assert.equal(noPhone.mode, "abstain");
  } finally {
    if (prior !== undefined) process.env.OLLAMA_URL = prior;
  }
});

test("grounded answer synthesis guard blocks hallucinated numbers, inversions, and entities", () => {
  const claim: Evidence = { docId: "g", title: "Guide.pdf", version: 1, page: 1, body: "Meals cost 500 rupees." };
  const negClaim: Evidence = { docId: "p", title: "Rules.pdf", version: 1, page: 1, body: "Parking is not allowed on Sundays." };
  const capClaim: Evidence = { docId: "c", title: "Contract.md", version: 1, page: 1, body: "Total aggregate liability shall not exceed fees paid in the preceding 12 months." };
  const skillsClaim: Evidence = { docId: "s", title: "Resume.pdf", version: 1, page: 1, body: "Databases: MongoDB, MySQL, Redis, Mongoose" };

  assert.equal(
    validateGeneratedAnswer("Meals cost 500 rupees.", [{ source: claim, text: claim.body, quote: claim.body }], "What do meals cost?"),
    "Meals cost 500 rupees.",
  );
  assert.equal(
    validateGeneratedAnswer("He knows MongoDB, MySQL, Redis, and Mongoose.", [{ source: skillsClaim, text: skillsClaim.body, quote: skillsClaim.body }], "What databases does he know?"),
    "He knows MongoDB, MySQL, Redis, and Mongoose.",
  );
  assert.equal(
    validateGeneratedAnswer("No, parking is not allowed on Sundays.", [{ source: negClaim, text: negClaim.body, quote: negClaim.body }], "Is parking allowed on Sundays?"),
    "No, parking is not allowed on Sundays.",
  );

  // Hallucinated number
  assert.equal(
    validateGeneratedAnswer("Meals cost 700 rupees.", [{ source: claim, text: claim.body, quote: claim.body }], "What do meals cost?"),
    undefined,
  );
  // Flipped polarity
  assert.equal(
    validateGeneratedAnswer("Meals do not cost 500 rupees.", [{ source: claim, text: claim.body, quote: claim.body }], "What do meals cost?"),
    undefined,
  );
  assert.equal(
    validateGeneratedAnswer("Parking is allowed on Sundays.", [{ source: negClaim, text: negClaim.body, quote: negClaim.body }], "Is parking allowed on Sundays?"),
    undefined,
  );
  // Passive inversion on "not exceed"
  assert.equal(
    validateGeneratedAnswer("Liability cap is not exceeded by fees paid in the preceding 12 months.", [{ source: capClaim, text: capClaim.body, quote: capClaim.body }], "What is the liability cap?"),
    undefined,
  );
  // Hallucinated proper noun / tech name
  assert.equal(
    validateGeneratedAnswer("He knows MongoDB and PostgreSQL.", [{ source: skillsClaim, text: skillsClaim.body, quote: skillsClaim.body }], "What databases does he know?"),
    undefined,
  );
  // Mock JSON echo rejected
  assert.equal(
    validateGeneratedAnswer('{"claims":[{"source":1,"unit":1}]}', [{ source: claim, text: claim.body, quote: claim.body }], "What do meals cost?"),
    undefined,
  );
});
