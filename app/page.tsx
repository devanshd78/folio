"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ChangeEvent } from "react";
import type { DocumentInfo } from "../server/store";
import type { Result, Claim } from "../server/rag";

type Space = { email: string; revision: number; documents: DocumentInfo[] };
type Turn = Result & { question: string };
type IconName =
  | "pages"
  | "upload"
  | "arrow"
  | "book"
  | "plus"
  | "check"
  | "close"
  | "exit"
  | "replace"
  | "trash"
  | "lock"
  | "quote"
  | "menu";
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, string> = {
    pages: "M7 3h9l4 4v14H7z M15 3v5h5 M4 7v14",
    upload: "M12 16V3 M7 8l5-5 5 5 M4 15v5h16v-5",
    arrow: "M4 12h15 M13 6l6 6-6 6",
    book: "M3 5c4-1 7 0 9 2 2-2 5-3 9-2v14c-3-1-6 0-9 2-3-2-6-3-9-2z M12 7v14",
    plus: "M12 5v14 M5 12h14",
    check: "M4 12l5 5L20 6",
    close: "M5 5l14 14 M19 5L5 19",
    exit: "M10 4H4v16h6 M9 12h12 M17 8l4 4-4 4",
    replace:
      "M3 10a9 9 0 0 1 15-5l3 3 M21 3v5h-5 M21 14A9 9 0 0 1 6 19l-3-3 M3 21v-5h5",
    trash: "M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7",
    lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3",
    quote: "M4 7h7v7l-4 4 M14 7h7v7l-4 4",
    menu: "M3 6h18 M3 12h18 M3 18h18",
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
function Brand() {
  return (
    <span className="brand">
      <span className="mark">
        <Icon name="book" size={23} />
      </span>
      folio<span className="brand-dot">.</span>
    </span>
  );
}
class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const file = body instanceof File;
  const response = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers: {
      "X-Folio-Request": "1",
      ...(body
        ? {
            "Content-Type": file
              ? "application/octet-stream"
              : "application/json",
          }
        : {}),
    },
    body: body ? (file ? body : JSON.stringify(body)) : undefined,
  });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      info.error ?? "The server is unavailable. Please retry.",
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong.";
}
function Auth({ done }: { done: () => Promise<void> }) {
  const [join, setJoin] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const fields = new FormData(e.currentTarget);
    try {
      await api(
        "auth/" + (join ? "signup" : "login"),
        "POST",
        Object.fromEntries(fields),
      );
      await done();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth-shell">
      <section className="auth-story">
        <Brand />
        <div className="story-content">
          <div className="kicker">
            <span className="rule" /> DOCUMENT WORKSPACE
          </div>
          <h1>
            Your documents,
            <br />
            <em>in conversation.</em>
          </h1>
          <p>Ask a question. Follow the citation back to the page.</p>
          <div className="paper" aria-label="Example cited document">
            <div className="paper-head">
              <Icon name="pages" /> FIELD NOTES <span>p. 04</span>
            </div>
            <div className="inkline" />
            <div className="inkline short" />
            <div className="highlight">Every answer starts with a source.</div>
            <div className="inkline" />
            <div className="inkline short" />
          </div>
        </div>
        <span className="story-foot">
          <Icon name="lock" size={15} /> Private document workspace
        </span>
      </section>
      <section className="auth-form">
        <div className="form-inner">
          <div className="tabs">
            <button
              className={join ? "chosen" : ""}
              onClick={() => {
                setJoin(true);
                setError("");
              }}
            >
              Sign up
            </button>
            <button
              className={!join ? "chosen" : ""}
              onClick={() => {
                setJoin(false);
                setError("");
              }}
            >
              Sign in
            </button>
          </div>
          <h2>{join ? "Create your workspace" : "Welcome back"}</h2>
          <p>
            {join
              ? "Keep your sources and conversations together."
              : "Sign in to open your documents."}
          </p>
          <form onSubmit={submit}>
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                required
                maxLength={254}
              />
            </label>
            <label>
              Password
              <input
                key={String(join)}
                name="password"
                type="password"
                minLength={join ? 10 : 1}
                maxLength={256}
                autoComplete={join ? "new-password" : "current-password"}
                placeholder={
                  join ? "At least 10 characters" : "Enter your password"
                }
                required
              />
            </label>
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <button disabled={busy} className="primary">
              {busy ? "Opening…" : join ? "Create workspace" : "Sign in"}
              <Icon name="arrow" />
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}
export default function Home() {
  const [space, setSpace] = useState<Space | null>(null),
    [loading, setLoading] = useState(true),
    [startError, setStartError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const s = await api<Space>("workspace");
      setSpace(s);
      setStartError("");
      return s;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setSpace(null);
        setStartError("");
        return null;
      }
      throw e;
    }
  }, []);
  const load = useCallback(async () => {
    try {
      await refresh();
    } catch (e) {
      setStartError(message(e));
    } finally {
      setLoading(false);
    }
  }, [refresh]);
  useEffect(() => {
    void load();
  }, [load]);
  if (loading || startError)
    return (
      <main className="startup">
        <Brand />
        {startError ? (
          <>
            <p role="alert">{startError}</p>
            <button onClick={load}>Retry</button>
          </>
        ) : (
          <p>Opening workspace…</p>
        )}
      </main>
    );
  if (!space)
    return (
      <Auth
        done={async () => {
          await refresh();
        }}
      />
    );
  return (
    <Workspace
      key={space.email}
      space={space}
      refresh={refresh}
      logout={async () => {
        await api("auth/logout", "POST");
        await refresh();
      }}
    />
  );
}
function Workspace({
  space,
  refresh,
  logout,
}: {
  space: Space;
  refresh: () => Promise<Space | null>;
  logout: () => Promise<void>;
}) {
  const [scope, setScope] = useState(""),
    [turns, setTurns] = useState<Turn[]>([]),
    [question, setQuestion] = useState(""),
    [asking, setAsking] = useState(false);
  const [source, setSource] = useState<Claim | null>(null),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [deleting, setDeleting] = useState<DocumentInfo | null>(null),
    [mobile, setMobile] = useState(false);
  const upload = useRef<HTMLInputElement>(null),
    replace = useRef<DocumentInfo | null>(null),
    bottom = useRef<HTMLDivElement>(null),
    revision = useRef(space.revision),
    request = useRef(0);
  useEffect(() => {
    if (revision.current !== space.revision) {
      revision.current = space.revision;
      request.current++;
      setAsking(false);
      setTurns([]);
      setSource(null);
      setDeleting(null);
      if (scope && !space.documents.some((d) => d.id === scope)) setScope("");
    }
  }, [space, scope]);
  useEffect(() => {
    let live = true;
    const poll = () => {
      if (live) void refresh().catch((e) => setError(message(e)));
    };
    const id = setInterval(poll, 6000);
    window.addEventListener("focus", poll);
    return () => {
      live = false;
      clearInterval(id);
      window.removeEventListener("focus", poll);
    };
  }, [refresh]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [turns, asking]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobile(false);
        setSource(null);
        setDeleting(null);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  function choose(s: string) {
    if (s !== scope) {
      request.current++;
      setAsking(false);
      setScope(s);
      setTurns([]);
      setSource(null);
      setQuestion("");
    }
    setMobile(false);
  }
  function pick(d: DocumentInfo | null) {
    replace.current = d;
    upload.current?.click();
  }
  async function add(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    setStatus("");
    if (file.size > 10 * 1024 * 1024) {
      setError("Choose a file up to 10 MB.");
      return;
    }
    const old = replace.current;
    setBusy(old ? "Replacing document…" : "Reading document…");
    try {
      await api(
        "documents" +
          (old ? "/" + old.id : "") +
          "?name=" +
          encodeURIComponent(file.name) +
          (old ? "&version=" + old.version : ""),
        old ? "PUT" : "POST",
        file,
      );
      await refresh();
      setStatus(old ? "New version indexed." : "Document ready.");
      setMobile(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
      replace.current = null;
    }
  }
  async function remove() {
    if (!deleting) return;
    setBusy("Deleting…");
    setError("");
    try {
      await api(
        "documents/" + deleting.id + "?version=" + deleting.version,
        "DELETE",
      );
      await refresh();
      setDeleting(null);
      setStatus("Document deleted.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  async function ask(e: FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || asking) return;
    const nonce = ++request.current;
    setError("");
    setStatus("");
    setAsking(true);
    try {
      const result = await api<Result & { revision: number }>("chat", "POST", {
        question: q,
        docId: scope || undefined,
        previous: turns.at(-1)?.question,
      });
      const current = await refresh();
      if (nonce === request.current && result.revision === current?.revision) {
        setTurns((t) => [...t, { ...result, question: q }]);
        setQuestion("");
      }
    } catch (e) {
      setError(message(e));
    } finally {
      if (nonce === request.current) setAsking(false);
    }
  }
  const current = space.documents.find((d) => d.id === scope);
  return (
    <main className="desk">
      <input
        type="file"
        ref={upload}
        accept=".pdf,.txt,.md"
        hidden
        onChange={add}
      />
      {mobile && (
        <button
          aria-label="Close library"
          className="scrim"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={"sidebar " + (mobile ? "shown" : "")}>
        <Brand />
        <div className="sidelabel">WORKSPACE</div>
        <button
          className={"scope " + (!scope ? "active" : "")}
          onClick={() => choose("")}
        >
          <Icon name="book" /> All documents{" "}
          <span className="count">{space.documents.length}</span>
        </button>
        <div className="section-label">
          <span>YOUR DOCUMENTS</span>
          <button
            className="icon"
            aria-label="Upload document"
            onClick={() => pick(null)}
            disabled={!!busy}
          >
            <Icon name="plus" size={17} />
          </button>
        </div>
        <div className="doclist">
          {space.documents.map((d) => (
            <div
              className={"docrow " + (scope === d.id ? "selected" : "")}
              key={d.id}
            >
              <button onClick={() => choose(d.id)} title={d.title}>
                <Icon name="pages" />
                <span>
                  {d.title}
                  <small>
                    {d.pages} {d.pages === 1 ? "page" : "pages"} · v{d.version}
                  </small>
                </span>
              </button>
              <div className="docactions">
                <button
                  aria-label={"Replace " + d.title}
                  title="Replace"
                  disabled={!!busy}
                  onClick={() => pick(d)}
                >
                  <Icon name="replace" size={14} />
                </button>
                <button
                  aria-label={"Delete " + d.title}
                  title="Delete"
                  disabled={!!busy}
                  onClick={() => setDeleting(d)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <button
          className="side-upload"
          onClick={() => pick(null)}
          disabled={!!busy}
        >
          <Icon name="upload" /> Upload document
        </button>
        <div className="account">
          <span className="avatar">{space.email[0].toUpperCase()}</span>
          <span title={space.email}>{space.email}</span>
          <button
            aria-label="Sign out"
            title="Sign out"
            onClick={() => void logout().catch((e) => setError(message(e)))}
          >
            <Icon name="exit" />
          </button>
        </div>
      </aside>
      <section className="conversation">
        <header>
          <button
            className="menu"
            aria-label="Open library"
            onClick={() => setMobile(true)}
          >
            <Icon name="menu" />
          </button>
          <span>Workspace</span>
          <span className="slash">/</span>
          <strong>{current?.title ?? "All documents"}</strong>
          <span className="private">
            <Icon name="lock" size={14} /> Private
          </span>
        </header>
        <div className="scroll">
          <div className="chat-inner">
            {!turns.length && (
              <div className="welcome">
                <span className="welcome-icon">
                  <Icon name="book" size={32} />
                </span>
                <div className="kicker">DOCUMENT CHAT</div>
                <h1>
                  {space.documents.length
                    ? "What do you want to find?"
                    : "Start with a document."}
                </h1>
                <p>
                  {space.documents.length
                    ? "Ask a question and inspect the passages behind the answer."
                    : "Upload a PDF, Markdown, or text file to ask your first question."}
                </p>
                {!space.documents.length && (
                  <button
                    className="primary"
                    disabled={!!busy}
                    onClick={() => pick(null)}
                  >
                    <Icon name="upload" /> Upload your first file
                  </button>
                )}
              </div>
            )}
            {turns.map((turn, i) => (
              <article key={i}>
                <div className="speaker">YOU</div>
                <h2>{turn.question}</h2>
                <div className="answer-label">
                  <Icon name="book" size={16} /> Folio
                </div>
                {turn.mode === "abstain" ? (
                  <p>
                    I couldn’t find enough evidence in the selected documents to
                    answer that question.
                  </p>
                ) : (
                  <>
                    {turn.mode === "excerpt" && (
                      <small>Exact source excerpt</small>
                    )}
                    {turn.mode === "passages" && (
                      <p>
                        The answer model is unavailable. These passages matched
                        your question.
                      </p>
                    )}
                    {turn.claims.map((c, j) => (
                      <div className="claim" key={j}>
                        {c.text ? <p>{c.text}</p> : <pre>{c.quote}</pre>}
                        <button
                          className="citation"
                          onClick={() => setSource(c)}
                        >
                          <Icon name="quote" size={13} />
                          {c.source.title} · p. {c.source.page} · v
                          {c.source.version}
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </article>
            ))}
            {asking && <p role="status">Searching your documents…</p>}
            <div ref={bottom} />
          </div>
        </div>
        <div className="composer">
          <div className="feedback" aria-live="polite">
            {error ? <span className="error">{error}</span> : busy || status}
          </div>
          <form onSubmit={ask}>
            <label htmlFor="question" className="sr-only">
              Question
            </label>
            <textarea
              id="question"
              value={question}
              maxLength={1000}
              disabled={!space.documents.length || !!busy}
              placeholder={
                space.documents.length
                  ? "Ask about your documents…"
                  : "Upload a document to start chatting…"
              }
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button
              className="send"
              aria-label="Send question"
              disabled={!question.trim() || asking || !!busy}
            >
              <Icon name="arrow" />
            </button>
          </form>
          <small>Scope · {current?.title ?? "All documents"}</small>
        </div>
      </section>
      {source && (
        <dialog open className="modal">
          <div className="modal-box evidence">
            <button
              className="dismiss"
              autoFocus
              aria-label="Close evidence"
              onClick={() => setSource(null)}
            >
              <Icon name="close" />
            </button>
            <div className="kicker">SOURCE EVIDENCE</div>
            <h2>{source.source.title}</h2>
            <small>
              Page {source.source.page} · Version {source.source.version}
            </small>
            <pre>
              {source.source.body.slice(
                0,
                source.source.body.indexOf(source.quote),
              )}
              <mark>{source.quote}</mark>
              {source.source.body.slice(
                source.source.body.indexOf(source.quote) + source.quote.length,
              )}
            </pre>
          </div>
        </dialog>
      )}
      {deleting && (
        <dialog open className="modal">
          <div className="modal-box">
            <div className="kicker">DOCUMENT LIBRARY</div>
            <h2>Delete this document?</h2>
            <p>
              “{deleting.title}” and its indexed passages will be permanently
              removed.
            </p>
            <div className="modal-actions">
              <button autoFocus onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button className="danger" disabled={!!busy} onClick={remove}>
                Delete document
              </button>
            </div>
          </div>
        </dialog>
      )}
    </main>
  );
}
