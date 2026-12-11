# Folio

Folio lets you ask questions across your private document library or within one file. Each answer opens to the extracted passage, page number and document version that support it. You can also browse a document page by page before deciding what to ask.

[Watch the captioned product demo and the decision I would defend](demo/folio-walkthrough.webm)

## Run locally

From the repository root, with Docker and Compose v2 installed, run

```sh
docker compose up --build
```

Open [Folio on localhost](http://localhost:3000) and create an account. The first startup downloads the container images, npm dependencies and the roughly 1 GB Qwen 2.5 1.5B model. The app opens while the model downloads. Check progress with `docker compose logs -f model`. An exit code of 0 for the model service means its download finished. No API key is needed.

Retrieval runs in Express and inference runs in the local Ollama container. Only the web port is published, on loopback. The `documents` volume holds the application database and the `models` volume caches weights. `docker compose down` stops the stack and preserves both volumes.

For development with Node 24, run `npm ci` and `npm run dev`. Set `OLLAMA_URL=http://127.0.0.1:11434` to use a running local Ollama with `qwen2.5:1.5b` installed. The optional `OLLAMA_MODEL` setting selects another installed local model with structured-output support. Without a model, the app can still return a labeled exact excerpt when the evidence is strong.

## Try it with the sample files

1. Upload [Fieldwork handbook v1](examples/Fieldwork-handbook-v1.pdf). Ask **What is the receipt deadline?** Open its citation. Page 2 gives the 14-day rule. Choose **Read page** to inspect the surrounding text.
2. Ask **What is the nightly hotel limit for Delhi?** The answer should include the column heading, Delhi and INR 4,500. Ask **Who designed the lunar lander?** to see an unsupported question declined.
3. Use **Replace** on the handbook and choose [Fieldwork handbook v2](examples/Fieldwork-handbook-v2.pdf). Ask the deadline question again. The current rule is 30 days, cited to version 2.
4. Open another browser profile and sign up with a second email to see its empty library. Delete the handbook in the original account. Its passages and previously displayed answers disappear from that workspace.

## How an answer is produced

1. **Authenticate and ingest.** Next.js and Tailwind provide the browser interface. Express authenticates the same-origin request with an opaque HttpOnly, SameSite cookie, and resolves its owner in SQLite. Passwords use salted scrypt. Only hashes of session tokens are persisted. Uploads accept PDF, UTF-8 TXT and Markdown.
2. **Extract and index.** A time-limited PDF.js subprocess extracts selectable text page by page. Horizontal positions help distinguish table cells. The chunker carries column headers into subsequent chunks of regular tables. Each chunk retains its physical page. Original upload bytes are discarded after parsing. The reader shows extracted text, including overlap at chunk boundaries.
3. **Retrieve and select.** A BM25-style lexical ranker scores the owner's current passages in the requested scope. Up to six passages supply numbered sentences and rows to Qwen. The model generates a structured selection of those numbers. The server validates the selection against the question and builds the displayed answer from the stored text. A model response cannot introduce wording, a number or a citation of its own. Competing exact matches are offered for inspection. Invalid selections and insufficient evidence produce an abstention.
4. **Verify freshness.** Every library mutation advances the owner's revision. Immediately after generation, the API rechecks the session and the revision before sending the answer. Replacement checks the expected version, then swaps the chunks and advances the version atomically. A failed parse preserves the readable version. Deletion removes the document and cascades to its chunks. The browser rechecks the revision before displaying an answer, refreshes across tabs, and clears conversation state when the revision changes.

## The decision I would defend

**Discard an in-flight answer when the owner's library changes.** Suppose a replacement extends a filing deadline from 14 to 30 days while the model is answering. The old quotation can be perfectly accurate and already obsolete. A change to another document can also introduce an exception that the initial retrieval missed. Checking one workspace revision catches both cases. The cost is an occasional retry, including when the changed file was irrelevant.

## Scope and risks

- **A real quote can answer the wrong question.** Exact evidence constrains fabrication, but retrieval can miss a synonym, a later exception or a conflicting clause. The model may select a related statement that does not settle the issue. This version prioritizes inspectable answers and abstention. Lexical ranking keeps the installation small. Retrieval quality and latency need evaluation on representative customer libraries before expanding usage.
- **Tables depend on layout.** Regular table rows are supported. Merged cells, multi-column reading order, cross-page headers and poor text layers can lose meaning. Scanned PDFs require OCR before upload. Keeping OCR out of this version avoids silently citing a misrecognized amount. Limits are 30 documents per account, 10 MB per file, 500 pages and 1.5 million extracted characters.
- **Document content is untrusted.** The model only receives candidate passages from the authenticated owner's scope. It has no tools. An instruction embedded in a passage can still bias its selection. The endpoint is restricted to loopback or the internal Ollama service, HTTP redirects are disabled, and cloud functionality is disabled in the Compose model server.
- **Privacy has a host boundary.** Deletion uses SQLite foreign keys and secure deletion. Chat history lives in browser memory. People with host or backup access can still read stored documents, and deletion cannot retract copies already exported. Shared workspaces, durable chat history and remote inference are outside the scope of this private local release. A public deployment would also need HTTPS, secure cookies, abuse controls, recovery and backup retention policies.

## AI setup and verification

I used Codex with the project instructions in [AGENTS.md](AGENTS.md). The runtime model instructions, structured response schema and evidence checks are in [server/rag.ts](server/rag.ts).

One AI-generated validator treated a verbatim quote and matching numbers as sufficient evidence for a separately generated claim. It could accept a reversed conclusion with the same amount. Reviewing that check exposed the gap. The current validator accepts only a source and unit number, constructs the displayed text from storage, and rejects model-supplied answer fields. The [evidence tests](tests/core.test.ts) exercise that boundary.

Run the checks with Node 24 after `npm ci`

```sh
npm test
npm run check
npm run build
```

The [HTTP integration test](tests/http.test.ts) creates two accounts, uploads real files, and exercises the same routes as the browser. It uses a controlled local model to hold an answer in flight during replacement, deletion and sign-out. It also tests private page reads, invalid selections, failed replacement, stale write attempts, actual PDF table lookup and refusal. The [PDF tests](tests/pdf.test.ts) check both sample versions and the tail of a long physical line. The demo records the browser flow using local exact-excerpt mode and closes with the freshness decision.

I also ran the production stack against the downloaded Qwen model. Through the web app's same-origin API it returned the Delhi hotel row, declined the lunar question, and changed its cited answer from 14 days on v1 to 30 days on v2 after replacement.

The submission includes a Git bundle with the full commit history and the 44-second demo. To make a fresh checkout from the bundle, run `git clone folio-submission.bundle folio-review`.
