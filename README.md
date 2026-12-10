# Folio

A private document workspace built for the ViralLens take-home. Upload a PDF, TXT or Markdown file, ask a question across your library or one document, then open a citation to inspect its passage, page and version.

## Run

Install Docker with Compose v2. From this directory run:

```sh
docker compose up --build
```

Open http://localhost:3000 and create an account. On the first run Docker needs internet access for packages, images and the Qwen 2.5 1.5B model. The model download runs separately, so the app opens while it downloads. See its progress with `docker compose logs -f model`. No API key is required. Inference and uploaded content stay on the host. Documents and model weights use named volumes.

For development, use Node 24, run `npm install` and then `npm run dev`. Set `OLLAMA_URL=http://127.0.0.1:11434` and `OLLAMA_MODEL=qwen2.5:1.5b` to use an existing Ollama installation with that model. With no model, the app returns a labeled exact excerpt, matching passages, or an abstention. Use `npm test` to run the automated checks and `npm run build` for the production frontend build.

## Try the example

1. Upload `examples/Fieldwork-handbook-v1.pdf` and ask “What is the receipt deadline?” Open the citation to see the 14-day rule on page 2. The page also has a small hotel-limit table.
2. Ask “Who is the astronaut on Mars?” The library has no matching evidence.
3. Use **Replace** beside the document and select `examples/Fieldwork-handbook-v2.pdf`. Ask again. The page now says 30 days and the citation shows version 2.
4. Delete the document. Its indexed passages disappear. Try a separate account to verify that it starts with an empty library.

## Implementation

- `app/` contains the Next.js and Tailwind interface. The browser uses same-origin API requests that Next forwards to Express.
- `server/main.ts` handles authentication, uploads and chat. Passwords use salted scrypt. The server stores hashes of opaque session tokens and sets HttpOnly, SameSite cookies. Enable `COOKIE_SECURE=true` behind HTTPS.
- `server/pdf-worker.ts` runs PDF.js in a separate, time-limited Node process. It groups selectable text by vertical position and sorts fragments horizontally to retain basic table rows. `server/ingest.ts` chunks each page with overlap. A malformed or empty replacement leaves the previous version intact.
- `server/store.ts` owns SQLite storage. The API derives the owner from the authenticated session before document lookup or retrieval. Replacement swaps passages and advances the version within one transaction. Deletion cascades to chunks. The app keeps original uploads in memory during parsing and discards them afterward.
- `server/rag.ts` ranks the user's passages with BM25-style lexical scoring. It submits up to six passages to the local model. A generated claim needs a valid source index, a verbatim quotation, and support for its numeric tokens. The interface lets the reader inspect the full passage. A workspace revision check after inference discards responses that raced a change.

## Decisions and risks

I would defend invalidating an in-flight answer whenever the library changes. Even if only one document was replaced, retrying a question costs little compared with quoting a retired policy. Conversation history stays in browser memory and is cleared on a revision change.

SQLite and lexical retrieval keep the first version small and reproducible. Exact names, amounts and policy terms work well. Paraphrases, cross-page tables, conflicting sources and complex multi-column layouts need evaluation. A verified quotation can still be misinterpreted, especially with negation, units or a wrong table column. Document text reaches the model as untrusted evidence. The model has no tools or access to other users' documents, but malicious text can still bias its answer. Exact-excerpt mode can also retrieve a sentence that mentions the right terms without resolving the question.

This version handles 30 documents per account, 10 MB per upload, 500 pages and 1.5 million extracted characters per document. Scanned image-only PDFs need OCR before upload. The app omits shared workspaces, OCR, vector search, durable chat history and password recovery to focus on document ownership and freshness. A public rollout would need HTTPS, stronger abuse controls, parser isolation at the OS level, backup retention rules, at-rest encryption and an evaluation set of real documents. SQLite secure deletion covers the application database. Separate backups or copies already seen by a user have their own lifecycle.

## AI setup and verification

The main implementation instructions are in `AGENTS.md`. The generation prompt and response validator are in `server/rag.ts`. One AI-generated implementation silently sliced unusually long physical lines at 100,000 characters. Reviewing the chunker against the long-file requirement exposed the lost tail. The regression test in `tests/pdf.test.ts` checks that the final clause is indexed.

The HTTP tests use a controlled model response for reproducible citation, privacy and concurrency checks. PDF tests use actual two-page files. The native browser walkthrough exercises the exact-excerpt path. A clean Docker build and a live Ollama generation still need verification on a Docker-enabled host.

The source archive includes the working tree and `folio-history.bundle`. To reconstruct the Git repository with its commits, run `git clone folio-history.bundle folio-repo` from the extracted folder.
