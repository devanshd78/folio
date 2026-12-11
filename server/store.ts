import { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash, randomBytes } from "node:crypto";

export class Problem extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export interface Passage {
  page: number;
  body: string;
}
export interface Evidence extends Passage {
  docId: string;
  title: string;
  version: number;
  seq?: number;
}
export type DocumentInfo = {
  id: string;
  title: string;
  version: number;
  pages: number;
  updated: number;
};
type Account = { id: string; password: string };
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,version INTEGER NOT NULL,pages INTEGER NOT NULL,updated INTEGER NOT NULL, UNIQUE(owner,title));
      CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY, doc TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,page INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chunks_by_doc ON chunks(doc);
    `);
  }
  account(email: string) {
    return this.db
      .prepare("SELECT id,password FROM users WHERE email=?")
      .get(email) as Account | undefined;
  }
  register(email: string, password: string) {
    if (this.account(email))
      throw new Problem(409, "An account with this email already exists.");
    const id = randomUUID();
    try {
      this.db
        .prepare("INSERT INTO users(id,email,password) VALUES (?,?,?)")
        .run(id, email, password);
    } catch (e) {
      if (e instanceof Error && /UNIQUE constraint failed/i.test(e.message))
        throw new Problem(409, "An account with this email already exists.");
      throw e;
    }
    return id;
  }
  session(owner: string) {
    const token = randomBytes(32).toString("hex");
    this.db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(digest(token), owner, Date.now() + 604800000);
    return token;
  }
  user(token: string) {
    return this.db
      .prepare(
        "SELECT u.id,u.email,u.revision FROM sessions s JOIN users u ON u.id=s.owner WHERE s.hash=? AND s.expires>?",
      )
      .get(digest(token), Date.now()) as
      { id: string; email: string; revision: number } | undefined;
  }
  logout(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE hash=?").run(digest(token));
  }
  list(owner: string) {
    return this.db
      .prepare(
        "SELECT id,title,version,pages,updated FROM docs WHERE owner=? ORDER BY updated DESC,id",
      )
      .all(owner) as DocumentInfo[];
  }
  revision(owner: string) {
    return this.db.prepare("SELECT revision FROM users WHERE id=?").get(owner)!
      .revision as number;
  }
  requireVersion(owner: string, id: string, version: number) {
    const document = this.db
      .prepare("SELECT version,pages FROM docs WHERE owner=? AND id=?")
      .get(owner, id) as Pick<DocumentInfo, "version" | "pages"> | undefined;
    if (!document) throw new Problem(404, "Document unavailable.");
    if (document.version !== version)
      throw new Problem(409, "This file changed. Refresh and retry.");
    return document;
  }
  readPage(owner: string, id: string, version: number, page: number) {
    const document = this.requireVersion(owner, id, version);
    if (!Number.isSafeInteger(page) || page < 1 || page > document.pages)
      throw new Problem(404, "Page unavailable.");
    const rows = this.db.prepare(`
      SELECT c.body FROM chunks c JOIN docs d ON c.doc=d.id
      WHERE d.owner=? AND d.id=? AND d.version=? AND c.page=? ORDER BY c.id
    `).all(owner, id, version, page) as { body: string }[];
    return { page, pages: document.pages, version, passages: rows.map((row) => row.body) };
  }
  passages(owner: string, docId?: string) {
    const query =
      "SELECT c.id AS seq,d.id AS docId,title,version,page,body FROM chunks c JOIN docs d ON c.doc=d.id WHERE d.owner=?";
    return (docId
      ? this.db.prepare(query + " AND d.id=? ORDER BY c.id").all(owner, docId)
      : this.db
          .prepare(query + " ORDER BY c.id")
          .all(owner)) as unknown as Evidence[];
  }
  mutate<T>(owner: string, operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db
        .prepare("UPDATE users SET revision=revision+1 WHERE id=?")
        .run(owner);
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  save(
    owner: string,
    title: string,
    pages: number,
    chunks: Passage[],
    target?: { id: string; version: number },
  ) {
    return this.mutate(owner, () => {
      const docs = this.list(owner);
      if (target) this.requireVersion(owner, target.id, target.version);
      if (
        docs.some(
          (d) => d.id !== target?.id && d.title.toLowerCase() === title.toLowerCase(),
        )
      )
        throw new Problem(
          409,
          "This filename already exists. Use Replace on the existing document.",
        );
      if (!target && docs.length >= 30)
        throw new Problem(422, "Your workspace holds up to 30 documents.");
      const id = target?.id ?? randomUUID();
      if (target) {
        this.db.prepare("DELETE FROM chunks WHERE doc=?").run(id);
        this.db
          .prepare(
            "UPDATE docs SET title=?,version=version+1,pages=?,updated=? WHERE id=? AND owner=?",
          )
          .run(title, pages, Date.now(), id, owner);
      } else
        this.db
          .prepare("INSERT INTO docs VALUES(?,?,?,?,?,?)")
          .run(id, owner, title, 1, pages, Date.now());
      const insert = this.db.prepare(
        "INSERT INTO chunks(doc,page,body) VALUES(?,?,?)",
      );
      for (const chunk of chunks) insert.run(id, chunk.page, chunk.body);
      return id;
    });
  }
  remove(owner: string, id: string, version: number) {
    this.mutate(owner, () => {
      this.requireVersion(owner, id, version);
      this.db.prepare("DELETE FROM docs WHERE owner=? AND id=?").run(owner, id);
    });
  }
}
