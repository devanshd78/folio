import express from "express";
import type { Request, Response, NextFunction } from "express";
import { mkdirSync } from "node:fs";
import { join, basename } from "node:path";
import { scrypt, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Store, Problem } from "./store.ts";
import { parseFile } from "./ingest.ts";
import { respond, retrieve, synthesizeAnswer } from "./rag.ts";
import { isLibraryOverviewRequest, isOverviewRequest, summarize, summarizeLibrary } from "./summary.ts";

const data = process.env.DATA_DIR ?? "data";
mkdirSync(data, { recursive: true });
const store = new Store(join(data, "folio.sqlite"));
const app = express();
const derive = promisify(scrypt);
const week = 7 * 24 * 60 * 60 * 1000;
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (
    !["GET", "HEAD"].includes(req.method) &&
    req.get("X-Folio-Request") !== "1"
  )
    return res.status(403).json({ error: "Reload the workspace and retry." });
  next();
});
app.use(express.json({ limit: "12kb" }));
const cookie = (req: Request) =>
  req.headers.cookie?.match(
    /(?:^|;\s*)folio_session=([a-f0-9]{64})(?:;|$)/,
  )?.[1] ?? "";
function sessionUser(req: Request) {
  const user = store.user(cookie(req));
  if (!user) throw new Problem(401, "Sign in to open your workspace.");
  const workspace = req.get("X-Folio-Workspace");
  if (workspace !== undefined && workspace !== encodeURIComponent(user.email))
    throw new Problem(409, "Your account changed. Refresh the workspace.");
  return user;
}
const sessionOptions = {
  httpOnly: true,
  secure: process.env.COOKIE_SECURE === "true",
  sameSite: "strict" as const,
  path: "/",
};
const attempts = new Map<string, { count: number; until: number }>();
setInterval(() => {
  for (const [key, a] of attempts)
    if (a.until < Date.now()) attempts.delete(key);
}, 60000).unref();
const dummySalt = randomBytes(16).toString("hex");
app.post("/api/auth/:action", async (req, res) => {
  const { action } = req.params;
  if (action === "logout") {
    if (req.get("X-Folio-Workspace") !== undefined) sessionUser(req);
    store.logout(cookie(req));
    res.clearCookie("folio_session", sessionOptions).sendStatus(204);
    return;
  }
  if (!["signup", "login"].includes(action))
    throw new Problem(404, "Unknown action.");
  const email = String(req.body?.email ?? "")
      .trim()
      .toLowerCase(),
    password = req.body?.password;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    typeof password !== "string" ||
    password.length > 256 ||
    (action === "signup" && password.length < 10)
  )
    throw new Problem(
      400,
      "Use a valid email and a password of 10–256 characters.",
    );
  const key = email;
  const prior = attempts.get(key);
  const counter =
    prior && prior.until > Date.now()
      ? prior
      : { count: 0, until: Date.now() + 600000 };
  attempts.set(key, counter);
  if (++counter.count > 18)
    throw new Problem(429, "Too many attempts. Try again in ten minutes.");
  const existing = store.account(email);
  const salt =
    action === "signup"
      ? randomBytes(16).toString("hex")
      : (existing?.password.split(".")[0] ?? dummySalt);
  const hash = (await derive(password, salt, 64)) as Buffer;
  let id: string;
  if (action === "signup")
    id = store.register(email, salt + "." + hash.toString("hex"));
  else {
    if (
      !existing ||
      !timingSafeEqual(
        hash,
        Buffer.from(existing.password.split(".")[1], "hex"),
      )
    )
      throw new Problem(401, "Email or password was incorrect.");
    id = existing.id;
  }
  attempts.delete(key);
  res
    .cookie("folio_session", store.session(id), {
      ...sessionOptions,
      maxAge: week,
    })
    .json({ email });
});
app.use("/api", (req, res, next) => {
  res.locals.user = sessionUser(req);
  next();
});
app.get("/api/workspace", (_req, res) => {
  const { id, email } = res.locals.user;
  res.json({ email, revision: store.revision(id), documents: store.list(id) });
});
function requireVersionParam(raw: unknown) {
  const version = Number(raw);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new Problem(400, "Invalid document version.");
  return version;
}
app.get("/api/documents/:id/pages/:page", (req, res) => {
  const result = store.readPage(
    res.locals.user.id,
    req.params.id,
    requireVersionParam(req.query.version),
    Number(req.params.page),
  );
  res.json(result);
});
let parsing = 0;
const upload = async (req: Request, res: Response) => {
  const owner = res.locals.user.id as string;
  const name = basename(
    String(req.query.name ?? "").replaceAll("\\", "/"),
  ).trim();
  if (
    !name ||
    name.length > 180 ||
    !Buffer.isBuffer(req.body) ||
    !req.body.length
  )
    throw new Problem(400, "Choose a file up to 10 MB.");
  if (parsing >= 3)
    throw new Problem(429, "The parser is busy. Try again shortly.");
  const target = req.params.id
    ? { id: String(req.params.id), version: requireVersionParam(req.query.version) }
    : undefined;
  if (target) store.requireVersion(owner, target.id, target.version);
  parsing++;
  try {
    const parsed = await parseFile(name, req.body);
    // The session can expire or be revoked while the upload is read and parsed.
    sessionUser(req);
    const id = store.save(owner, name, parsed.pages, parsed.chunks, target);
    res.status(target ? 200 : 201).json({ id });
  } finally {
    parsing--;
  }
};
const raw = express.raw({ type: "application/octet-stream", limit: "10mb" });
app.post("/api/documents", raw, upload);
app.put("/api/documents/:id", raw, upload);
app.delete("/api/documents/:id", (req, res) => {
  store.remove(
    res.locals.user.id,
    req.params.id,
    requireVersionParam(req.query.version),
  );
  res.sendStatus(204);
});
const generating = new Set<string>();
app.post("/api/chat", async (req, res) => {
  const owner = res.locals.user.id as string,
    q = req.body?.question;
  if (typeof q !== "string" || !q.trim() || q.length > 1000)
    throw new Problem(400, "Ask a question of 1–1,000 characters.");
  const doc = req.body?.docId;
  const overview = isOverviewRequest(q);
  const libraryOverview = isLibraryOverviewRequest(q);
  const documents = doc != null || overview ? store.list(owner) : [];
  if (
    doc != null &&
    (typeof doc !== "string" || !documents.some((d) => d.id === doc))
  )
    throw new Problem(404, "Document unavailable.");
  if (overview && !libraryOverview && doc == null && documents.length > 1)
    throw new Problem(400, "Select one document in your library to summarize it.");
  if (generating.has(owner) || generating.size >= 4)
    throw new Problem(
      429,
      "Another question is processing. Try again shortly.",
    );
  generating.add(owner);
  try {
    const revision = store.revision(owner);
    const previous =
      typeof req.body.previous === "string"
        ? req.body.previous.slice(0, 1000)
        : "";
    const followup =
      previous &&
      (/^(?:and|what about|how about|same for)\b/i.test(q.trim()) ||
        /\b(it|its|that|those|they|them|their|also|too)\b/i.test(q));
    const scope = doc ?? (overview && documents.length === 1 ? documents[0].id : undefined);
    const passages = store.passages(owner, scope);
    let result = overview
      ? scope
        ? summarize(passages)
        : summarizeLibrary(passages)
      : await respond(
          q,
          retrieve(followup ? q + " " + previous : q, passages),
          followup ? previous : "",
        );
    if (overview && result.mode === "summary" && result.claims.length) {
      const answer = await synthesizeAnswer(q, result.claims);
      if (answer) result = { ...result, answer };
    }
    // Every document write increments its owner's revision in the same
    // transaction. Check the authenticated snapshot after inference and send
    // synchronously, without yielding between the check and serialization.
    if (sessionUser(req).revision !== revision)
      throw new Problem(
        409,
        "Your documents changed. Ask again for current evidence.",
      );
    res.json({ ...result, revision });
  } finally {
    generating.delete(owner);
  }
});
app.use(
  (
    err: Error & { status?: number },
    _req: Request,
    res: Response,
    _next: NextFunction,
  ) => {
    const status = err.status ?? 500;
    res
      .status(status)
      .json({
        error:
          err instanceof Problem
            ? err.message
            : status === 413
              ? "File or request is too large."
              : status === 400
                ? "Invalid request."
                : "The request could not be completed.",
      });
  },
);
app.listen(Number(process.env.API_PORT ?? 4001), "127.0.0.1");
