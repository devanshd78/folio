# Folio

Folio lets you ask questions across your private document library or within one file. Each answer opens to the extracted passage, page number and document version that support it. You can also summarize unknown files or browse any document page by page before deciding what to ask.

[Watch the captioned product demo and the decision I would defend](demo/folio-walkthrough.webm)

## Run locally

From the repository root, with Docker and Compose v2 installed, run

```sh
docker compose up --build
```

Open [Folio on localhost](http://localhost:3000) and create an account. The first startup downloads the container images, npm dependencies and the roughly 1 GB Qwen 2.5 1.5B model. The app opens while the model downloads. Check progress with `docker compose logs -f model`. An exit code of 0 for the model service means its download finished. No API key is needed.

Retrieval runs in Express and inference runs in the local Ollama container. Only the web port is published, on loopback. The `documents` volume holds the application database and the `models` volume caches weights. `docker compose down` stops the stack and preserves both volumes.

For development with Node 24, run `npm ci` and `npm run dev`. Set `OLLAMA_URL=http://127.0.0.1:11434` to use a running local Ollama with `qwen2.5:1.5b` installed. The optional `OLLAMA_MODEL` setting selects another installed local model with structured-output support. Without a model, the app can still return a labeled exact excerpt or document overview when the evidence is strong.

## Try it with the sample files

1. Upload or drag-and-drop [Fieldwork handbook v1](examples/Fieldwork-handbook-v1.pdf). Ask **What is the receipt deadline?** Open its citation. Page 2 gives the 14-day rule. Choose **Read page** to inspect the surrounding text.
2. Ask **What is the nightly hotel limit for Delhi?** (or **What about Pune?** as a follow-up). The answer includes the column heading, city, and rate. Ask **Who designed the lunar lander?** to see an unsupported question declined.
3. Upload another file or use **Summarize this document** / **Summarize library** (or ask *"What is inside this document?"*) to preview cited excerpts across sections and pages without reading every page first.
4. Use **Replace** on the handbook and choose [Fieldwork handbook v2](examples/Fieldwork-handbook-v2.pdf). Ask the deadline question again. The current rule is 30 days, cited to version 2.
5. Open another browser profile and sign up with a second email to see its empty library. Delete the handbook in the original account. Its passages and previously displayed answers disappear from that workspace.

## How an answer is produced

1. **Authenticate and ingest.** Next.js and Tailwind CSS provide the browser interface. Express authenticates the same-origin request with an opaque `HttpOnly`, `SameSite=Strict` cookie, checks `X-Folio-Request` and `X-Folio-Workspace` headers against CSRF and cross-tab mismatch, and resolves the owner in SQLite. Passwords use salted scrypt. Only SHA-256 hashes of session tokens are persisted. Uploads accept PDF, UTF-8 TXT and Markdown up to 10 MB.
2. **Extract and index.** A time- and memory-limited PDF.js subprocess (`isEvalSupported: false`) extracts selectable text page by page. Horizontal positions and font-height fallbacks distinguish table columns. The chunker folds short wrapped table cell continuations, skips dividers, and repeats column headers across subsequent chunks of regular tables (up to 1,400 chars). Each chunk retains its physical page, original upload bytes are discarded, and the reader shows extracted text with chunk boundary overlap.
3. **Retrieve, summarize, select, and synthesize.** Whole-document and multi-document overview requests trigger a deterministic verbatim summarizer ([server/summary.ts](server/summary.ts)) that selects representative sentences and table samples across distinct headings or pages. For factual questions, a BM25-style lexical ranker with English inflection, structural signal detection (document title/name, email, phone, degree, employer), and domain normalization scores the owner's current passages in the requested scope (expanding follow-ups with the prior question). Up to six passages supply numbered sentences and rows to Qwen via JSON Schema. The server validates selections against the question's entities and qualifiers (`validateClaims`), then asks Qwen to phrase a concise 1–2 sentence answer from ONLY those verified quotes (`synthesizeAnswer`), guarded by `validateGeneratedAnswer` against fabricated numbers, flipped negations, passive inversions, or invented entities. Competing exact matches are offered for inspection, while invalid selections or weak evidence abstain.
4. **Verify freshness.** Every library mutation advances the owner's `revision` inside a `BEGIN IMMEDIATE` transaction. Immediately after generation, the API rechecks the authenticated session and `revision` before sending the answer. Replacement verifies the expected version, swaps chunks, and increments the document version atomically; failed parses keep the prior version intact. Deletion cascades to chunks under SQLite `PRAGMA secure_delete=ON` and `journal_mode=DELETE`. The browser rechecks revisions before rendering answers, syncs across tabs via `BroadcastChannel` and periodic polling, and clears stale conversation state whenever the workspace revision changes.

## The decision I would defend

**Discard an in-flight answer when the owner's library changes.** Suppose a replacement extends a filing deadline from 14 to 30 days while the model is answering. The old quotation can be perfectly accurate and already obsolete. A change to another document can also introduce an exception that the initial retrieval missed. Checking one workspace revision catches both cases. The cost is an occasional retry, including when the changed file was irrelevant.

## Scope and risks

- **A real quote can answer the wrong question.** Exact evidence constrains fabrication, and inflection normalization plus single-doc multi-sentence validation helps plain-language recall, yet lexical retrieval can still miss unfamiliar synonyms, later exceptions, or conflicting clauses. This version prioritizes inspectable verbatim citations and honest abstention over speculative synthesis. Lexical ranking keeps the container footprint small; semantic retrieval and cross-document reasoning should be evaluated against representative customer libraries before expanding scope.
- **Tables depend on layout.** Regular single-line and mildly wrapped table rows are supported, along with Markdown tables with empty interior cells. Complex merged cells, multi-column page layouts, cross-page tables without repeated headers, and poor PDF text layers can lose structure. Scanned PDFs require OCR before upload—keeping OCR out avoids silently citing misrecognized amounts. Workspace limits are 30 documents per account, 10 MB per file, 500 pages, and 1.5 million extracted characters.
- **Document content is untrusted.** The model only receives candidate passages from the authenticated owner's scope and has no tools. Embedded prompt instructions can still bias unit selection, though output schema and verbatim reconstruction prevent arbitrary text generation. Model URLs are restricted to loopback hosts or the internal `ollama` service, HTTP redirects are disabled, and cloud inference is disabled in Compose.
- **Privacy has a host boundary.** Deletion uses SQLite foreign keys and `secure_delete=ON`. Chat history lives only in browser memory. Host or backup administrators can still access stored text on disk, and deletion cannot retract already-exported copies. Shared workspaces, durable server-side chat logs, and remote inference are omitted in this private local release. Public deployment would require HTTPS (`COOKIE_SECURE=true`), IP/distributed abuse controls, account recovery, and encrypted backup retention policies.

## AI setup and verification

I used AI coding agents with the repository rules in [AGENTS.md](AGENTS.md). The runtime model instructions, structured selection schema, and evidence validators live in [server/rag.ts](server/rag.ts).

One early AI-generated validator accepted a verbatim quote and matching numbers alongside a separately generated answer string—allowing a reversed conclusion with the same figures. Catching that flaw led to replacing freeform output with `{ source, unit }` index-only selection where the server reconstructs every displayed claim directly from stored chunks. Look at [tests/core.test.ts](tests/core.test.ts) for those boundary assertions.

Run the verification suite with Node 24 after `npm ci`:

```sh
npm test
npm run check
npm run build
```

The [HTTP integration test](tests/http.test.ts) creates two isolated accounts, uploads real files, exercises the same API routes as the browser, tests single-doc and multi-doc summaries, and uses a controlled mock model to hold inference in flight across document replacement, deletion, and sign-out (including slow `Expect: 100-continue` upload revocation). [tests/core.test.ts](tests/core.test.ts) covers multi-tenant isolation, table header retention, wrapped rows, entity/qualifier gating, plain-language paraphrases, meta-question matching (name/email/phone/degree), grounded-answer guardrails (numbers/negations/inversions/entities), overview detection, and loopback inference enforcement. [tests/pdf.test.ts](tests/pdf.test.ts) verifies both PDF handbook versions and long-line chunking (16 automated tests total).

The Docker Compose stack was also exercised end-to-end against live `qwen2.5:1.5b` via Playwright Chromium across signup, drag-and-drop/file upload, PDF table lookup, follow-ups, unsupported-question refusal, `v1` -> `v2` replacement, citation inspection, `PageReader`, library summaries, second-account privacy isolation, and deletion.

To make a fresh checkout from the included Git bundle, run `git clone folio-submission.bundle folio-review`.
