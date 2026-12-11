"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ChangeEvent, ReactNode } from "react";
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
function Modal({
  titleId,
  onDismiss,
  children,
}: {
  titleId: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === ref.current) onDismiss();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onDismiss();
      }}
    >
      <div className="modal-box">{children}</div>
    </dialog>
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
  workspaceEmail?: string,
): Promise<T> {
  const file = body instanceof File;
  const response = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers: {
      "X-Folio-Request": "1",
      ...(workspaceEmail && {
        "X-Folio-Workspace": encodeURIComponent(workspaceEmail),
      }),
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
function SummaryCoverage({ claims, documents }: { claims: Claim[]; documents: DocumentInfo[] }) {
  const source = claims[0]?.source;
  if (!source) return null;
  const distinctDocs = new Set(claims.map((c) => c.source.docId)).size;
  if (distinctDocs > 1) {
    return (
      <p className="summary-coverage">
        Selected excerpts across <strong>{distinctDocs} documents</strong>
      </p>
    );
  }
  const doc = documents.find((d) => d.id === source.docId && d.version === source.version);
  const pages = new Set(claims.map((c) => c.source.page)).size;
  return (
    <p className="summary-coverage">
      Selected excerpts from <strong>{source.title}</strong>
      {doc && <> · {pages} of {doc.pages} {doc.pages === 1 ? "page" : "pages"} cited</>}
    </p>
  );
}
type DocumentPage = {
  page: number;
  pages: number;
  version: number;
  passages: string[];
};
function PageReader({
  document,
  initialPage,
  email,
  onDismiss,
  refresh,
}: {
  document: DocumentInfo;
  initialPage: number;
  email: string;
  onDismiss: () => void;
  refresh: () => Promise<Space | null>;
}) {
  const [page, setPage] = useState(initialPage);
  const [content, setContent] = useState<DocumentPage | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setContent(null);
    setError("");
    async function readPage() {
      try {
        const result = await api<DocumentPage>(
          `documents/${document.id}/pages/${page}?version=${document.version}`,
          "GET",
          undefined,
          email,
        );
        if (active) setContent(result);
      } catch (e) {
        if (!active) return;
        setError(message(e));
        if (e instanceof ApiError && [401, 404, 409].includes(e.status)) {
          try {
            await refresh();
          } catch (refreshError) {
            if (active) setError(message(refreshError));
          }
        }
      }
    }
    void readPage();
    return () => {
      active = false;
    };
  }, [document.id, document.version, email, page, attempt, refresh]);
  return (
    <Modal titleId="reader-title" onDismiss={onDismiss}>
      <button className="dismiss" autoFocus aria-label="Close document preview" onClick={onDismiss}>
        <Icon name="close" />
      </button>
      <div className="kicker">EXTRACTED TEXT</div>
      <h2 id="reader-title">{document.title}</h2>
      <label className="page-jump">
        Page
        <select value={page} onChange={(e) => setPage(Number(e.target.value))}>
          {Array.from({ length: document.pages }, (_, i) => (
            <option key={i + 1} value={i + 1}>{i + 1}</option>
          ))}
        </select>
        of {document.pages} · Version {document.version}
      </label>
      <div className="page-passages" key={page} aria-busy={!content && !error}>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button className="reader-button" onClick={() => setAttempt(attempt + 1)}>Retry</button>
          </>
        ) : content?.page === page ? (
          content.passages.length
            ? content.passages.map((body, i) => <pre key={i}>{body}</pre>)
            : <p>This page has no selectable text.</p>
        ) : <p role="status">Loading page…</p>}
      </div>
      <div className="reader-controls">
        <button className="reader-button" disabled={page === 1} onClick={() => setPage(page - 1)}>
          Previous page
        </button>
        <button className="reader-button" disabled={page === document.pages} onClick={() => setPage(page + 1)}>
          Next page
        </button>
      </div>
    </Modal>
  );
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
          <figure className="paper" aria-label="Example citation from the Fieldwork handbook">
            <div className="paper-head">
              <Icon name="pages" /> FIELDWORK HANDBOOK <span>p. 02</span>
            </div>
            <div className="inkline" />
            <div className="inkline short" />
            <blockquote className="highlight">The receipt deadline is 14 days after purchase.</blockquote>
            <div className="inkline" />
            <div className="inkline short" />
          </figure>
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
              aria-pressed={join}
              disabled={busy}
              onClick={() => {
                setJoin(true);
                setError("");
              }}
            >
              Sign up
            </button>
            <button
              className={!join ? "chosen" : ""}
              aria-pressed={!join}
              disabled={busy}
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
              ? "Upload your files and ask questions with page citations."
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
  const channel = useRef<BroadcastChannel | null>(null);
  const nextRead = useRef(0);
  const appliedRead = useRef(0);
  const latestSpace = useRef<Space | null>(null);
  const invalidateReads = useCallback(() => {
    appliedRead.current = ++nextRead.current;
    latestSpace.current = null;
  }, []);
  const refresh = useCallback(async () => {
    const sequence = ++nextRead.current;
    try {
      const s = await api<Space>("workspace");
      if (sequence < appliedRead.current) return latestSpace.current;
      appliedRead.current = sequence;
      latestSpace.current = s;
      setSpace(s);
      setStartError("");
      return s;
    } catch (e) {
      if (sequence < appliedRead.current) return latestSpace.current;
      if (e instanceof ApiError && e.status === 401) {
        appliedRead.current = sequence;
        latestSpace.current = null;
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
    if (!("BroadcastChannel" in window)) return;
    const updates = new BroadcastChannel("folio-workspace");
    channel.current = updates;
    updates.onmessage = () => {
      invalidateReads();
      void load();
    };
    return () => {
      channel.current = null;
      updates.close();
    };
  }, [load, invalidateReads]);
  const afterChange = async () => {
    invalidateReads();
    channel.current?.postMessage("refresh");
    try {
      await refresh();
    } catch (e) {
      latestSpace.current = null;
      setSpace(null);
      setStartError(message(e));
      throw e;
    }
  };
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
  if (!space) return <Auth done={afterChange} />;
  return (
    <Workspace
      key={space.email}
      space={space}
      refresh={refresh}
      afterChange={afterChange}
      logout={async () => {
        await api("auth/logout", "POST", undefined, space.email);
        await afterChange();
      }}
    />
  );
}
function Workspace({
  space,
  refresh,
  afterChange,
  logout,
}: {
  space: Space;
  refresh: () => Promise<Space | null>;
  afterChange: () => Promise<void>;
  logout: () => Promise<void>;
}) {
  const [scope, setScope] = useState(""),
    [turns, setTurns] = useState<Turn[]>([]),
    [question, setQuestion] = useState(""),
    [pendingQuestion, setPendingQuestion] = useState("");
  const asking = Boolean(pendingQuestion);
  const [source, setSource] = useState<Claim | null>(null),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [deleting, setDeleting] = useState<DocumentInfo | null>(null),
    [mobile, setMobile] = useState(false),
    [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<{ doc: DocumentInfo; page: number } | null>(null);
  const upload = useRef<HTMLInputElement>(null),
    replace = useRef<DocumentInfo | null>(null),
    bottom = useRef<HTMLDivElement>(null),
    revision = useRef(space.revision),
    request = useRef(0),
    pollFailed = useRef(false);
  useLayoutEffect(() => {
    if (revision.current !== space.revision) {
      revision.current = space.revision;
      request.current++;
      setPendingQuestion("");
      if (asking)
        setStatus("Your documents changed. Send the question again for current evidence.");
      setTurns([]);
      setSource(null);
      setDeleting(null);
      setPreview(null);
      if (scope && !space.documents.some((d) => d.id === scope)) setScope("");
    }
  }, [space, scope, asking]);
  useEffect(() => {
    let live = true;
    const poll = () => {
      if (!live) return;
      void refresh()
        .then(() => {
          if (live && pollFailed.current) {
            pollFailed.current = false;
            setError("");
          }
        })
        .catch((e) => {
          if (live) {
            pollFailed.current = true;
            setError(message(e));
          }
        });
    };
    const id = setInterval(poll, 6000);
    window.addEventListener("focus", poll);
    window.addEventListener("pageshow", poll);
    return () => {
      live = false;
      clearInterval(id);
      window.removeEventListener("focus", poll);
      window.removeEventListener("pageshow", poll);
    };
  }, [refresh]);
  useEffect(() => {
    if (turns.length || asking) bottom.current?.scrollIntoView({ block: "nearest" });
  }, [turns, asking]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobile(false);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  function choose(s: string) {
    if (s !== scope) {
      request.current++;
      setPendingQuestion("");
      setScope(s);
      setTurns([]);
      setSource(null);
      setQuestion("");
      setError("");
      setStatus("");
    }
    setMobile(false);
  }
  function pick(d: DocumentInfo | null) {
    replace.current = d;
    upload.current?.click();
  }
  async function handleFailure(e: unknown) {
    setError(message(e));
    if (e instanceof ApiError && (e.status === 401 || e.status === 409))
      await refresh().catch((err) => setError(message(err)));
  }
  async function uploadFile(file: File, old: DocumentInfo | null) {
    setError("");
    setStatus("");
    if (!/\.(pdf|txt|md)$/i.test(file.name)) {
      setError("Choose a PDF, TXT or Markdown file.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("Choose a file up to 10 MB.");
      return;
    }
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
        space.email,
      );
      await afterChange();
      setStatus(old ? "New version indexed." : "Document ready.");
      setMobile(false);
    } catch (e) {
      await handleFailure(e);
    } finally {
      setBusy("");
      replace.current = null;
    }
  }
  async function add(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await uploadFile(file, replace.current);
  }
  async function remove() {
    if (!deleting) return;
    setBusy("Deleting…");
    setError("");
    try {
      await api(
        "documents/" + deleting.id + "?version=" + deleting.version,
        "DELETE",
        undefined,
        space.email,
      );
      await afterChange();
      setDeleting(null);
      setStatus("Document deleted.");
    } catch (e) {
      await handleFailure(e);
    } finally {
      setBusy("");
    }
  }
  async function ask(input: string) {
    const q = input.trim();
    if (!q || asking || busy || !space.documents.length) return;
    const nonce = ++request.current;
    setError("");
    setStatus("");
    setPendingQuestion(q);
    try {
      const result = await api<Result & { revision: number }>(
        "chat",
        "POST",
        { question: q, docId: scope || undefined, previous: turns.at(-1)?.question },
        space.email,
      );
      const current = await refresh();
      if (nonce !== request.current) return;
      if (
        current?.email === space.email &&
        result.revision === current.revision &&
        result.revision === space.revision
      ) {
        setTurns((t) => [...t, { ...result, question: q }]);
        setQuestion((draft) => draft.trim() === q ? "" : draft);
      } else {
        setStatus("Your workspace changed. Send the question again for current evidence.");
      }
    } catch (e) {
      if (nonce === request.current) await handleFailure(e);
    } finally {
      if (nonce === request.current) setPendingQuestion("");
    }
  }
  async function inspect(c: Claim) {
    const selection = request.current;
    try {
      const latest = await refresh();
      if (selection !== request.current || latest?.email !== space.email) return;
      if (latest.revision !== space.revision ||
          !latest.documents.some((d) => d.id === c.source.docId && d.version === c.source.version)) {
        setStatus("This source changed. Ask again to see current evidence.");
        return;
      }
      setSource(c);
    } catch (e) {
      await handleFailure(e);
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
                  <span className="doctitle">{d.title}</span>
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
                  onClick={() => {
                    setError("");
                    setDeleting(d);
                  }}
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
            onClick={() => void logout().catch(handleFailure)}
          >
            <Icon name="exit" />
          </button>
        </div>
      </aside>
      <section
        className={"conversation" + (dragging ? " drop-active" : "")}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            if (!busy) setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node))
            setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (busy) return;
          const files = e.dataTransfer.files;
          if (files.length > 1) {
            setError("Drop one file at a time.");
            return;
          }
          const dropped = files[0];
          if (dropped) void uploadFile(dropped, null);
        }}
      >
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
          {current && (
            <button className="reader-button" onClick={() => setPreview({ doc: current, page: 1 })}>
              <Icon name="pages" size={15} /> Read pages
            </button>
          )}
          {turns.length > 0 && !asking && !busy && (
            <button
              className="reader-button"
              onClick={() => {
                setTurns([]);
                setSource(null);
                setError("");
                setStatus("");
              }}
            >
              Clear chat
            </button>
          )}
          <span className="private">
            <Icon name="lock" size={14} /> Private
          </span>
        </header>
        <div className="scroll">
          <div className="chat-inner">
            {!turns.length && !asking && (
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
                    : "Upload a PDF with selectable text, a Markdown file, or a text file up to 10 MB."}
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
                    {turn.mode === "summary" && (
                      <SummaryCoverage claims={turn.claims} documents={space.documents} />
                    )}
                    {turn.mode === "passages" && (
                      <p>
                        Several passages match. I couldn’t determine a single
                        answer from this evidence.
                      </p>
                    )}
                    {turn.answer && (
                      <p className="ai-answer">{turn.answer}</p>
                    )}
                    {turn.answer && turn.mode === "answer" ? (
                      <div className="evidence-strip">
                        <div className="citation-list">
                          {turn.claims.map((c, j) => (
                            <button
                              key={j}
                              className="citation"
                              onClick={() => void inspect(c)}
                            >
                              <Icon name="quote" size={13} />
                              {c.source.title} · p. {c.source.page} · v
                              {c.source.version}
                            </button>
                          ))}
                        </div>
                        <details className="evidence-details">
                          <summary>Supporting source quote</summary>
                          {turn.claims.map((c, j) => (
                            <div className="claim" key={j}>
                              {c.text && !c.text.includes("\n") ? <p>{c.text}</p> : <pre>{c.text || c.quote}</pre>}
                            </div>
                          ))}
                        </details>
                      </div>
                    ) : (
                      turn.claims.map((c, j) => (
                        <div className="claim" key={j}>
                          {turn.mode === "summary" && c.section && (c.section !== turn.claims[j - 1]?.section || c.source.docId !== turn.claims[j - 1]?.source.docId) && (
                            <h3 className="summary-section">{c.section}</h3>
                          )}
                          {c.text && !c.text.includes("\n") ? <p>{c.text}</p> : <pre>{c.text || c.quote}</pre>}
                          <button
                            className="citation"
                            onClick={() => void inspect(c)}
                          >
                            <Icon name="quote" size={13} />
                            {c.source.title} · p. {c.source.page} · v
                            {c.source.version}
                          </button>
                        </div>
                      ))
                    )}
                  </>
                )}
              </article>
            ))}
            {asking && (
              <article>
                <div className="speaker">YOU</div>
                <h2>{pendingQuestion}</h2>
                <p role="status" className="answer-label">
                  <Icon name="book" size={16} /> Searching your documents…
                </p>
              </article>
            )}
            <div ref={bottom} />
          </div>
        </div>
        <div className="composer">
          <div className="feedback" aria-live="polite">
            {error ? <span className="error">{error}</span> : busy || status}
          </div>
          <form onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}>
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
              disabled={!space.documents.length || !question.trim() || asking || !!busy}
            >
              <Icon name="arrow" />
            </button>
          </form>
          <div className="composer-scope">
            <small>Scope · {current?.title ?? "All documents"}</small>
            {(current || space.documents.length === 1) ? (
              <button
                disabled={asking || !!busy}
                onClick={() => void ask("Summarize this document.")}
              >
                Summarize this document
              </button>
            ) : space.documents.length > 1 ? (
              <button
                disabled={asking || !!busy}
                onClick={() => void ask("Summarize my documents.")}
              >
                Summarize library
              </button>
            ) : null}
          </div>
        </div>
      </section>
      {source && (
        <Modal titleId="source-title" onDismiss={() => setSource(null)}>
            <button
              className="dismiss"
              autoFocus
              aria-label="Close evidence"
              onClick={() => setSource(null)}
            >
              <Icon name="close" />
            </button>
            <div className="kicker">SOURCE EVIDENCE</div>
            <h2 id="source-title">{source.source.title}</h2>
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
            <button
              className="reader-button mt-4"
              onClick={() => {
                const doc = space.documents.find((d) => d.id === source.source.docId);
                if (doc) {
                  setSource(null);
                  setPreview({ doc, page: source.source.page });
                }
              }}
            >
              <Icon name="pages" size={15} /> Read page
            </button>
        </Modal>
      )}
      {preview && (
        <PageReader
          document={preview.doc}
          initialPage={preview.page}
          email={space.email}
          onDismiss={() => setPreview(null)}
          refresh={refresh}
        />
      )}
      {deleting && (
        <Modal titleId="delete-title" onDismiss={() => setDeleting(null)}>
            <h2 id="delete-title">Delete this document?</h2>
            <p>
              “{deleting.title}” and its indexed passages will be permanently
              removed.
            </p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="modal-actions">
              <button autoFocus onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button className="danger" disabled={!!busy} onClick={remove}>
                Delete document
              </button>
            </div>
        </Modal>
      )}
    </main>
  );
}
