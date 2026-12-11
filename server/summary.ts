import type { Evidence } from "./store.ts";
import type { Claim, Result } from "./rag.ts";
import { isHeader, tableCells } from "./table.ts";

// Match whole-document requests. "Summarize the refund policy in section 4"
// remains a topical question and must pass the factual evidence checks.
const singularDoc = "(?:my|the|this|that|selected|uploaded|attached|entire|whole|current)? *(?:document|file|pdf|text|resume|cv|report|handbook|manual|contract|policy|article|paper)|this|that|it";
const pluralDocs = "(?:my|the|these|all|selected|uploaded|attached)? *(?:documents|files|pdfs|library|workspace|them|these|everything)";
const subject = "(?:" + pluralDocs + "|" + singularDoc + ")";
const overview = "(?:a |an |the )?(?:(?:brief|quick|short|concise|high level|detailed) )?(?:summary|overview|synopsis|recap|outline|main points|key points|key takeaways|highlights|contents?)";
const overviewRequests = [
  new RegExp("^(?:summari[sz]e|outline|sum up|walk me through)(?: " + subject + ")?$"),
  new RegExp("^(?:(?:give|show|provide|write|generate|create)(?: me)? )?" + overview + "(?: (?:of|for|from|in) " + subject + ")?$"),
  new RegExp("^(?:tell me )?what (?:is " + subject + " (?:about|all about)|(?:is|are) (?:in|inside) " + subject + "|do(?:es)? " + subject + " (?:cover|discuss|describe|contain|include|say))$"),
  new RegExp("^what (?:are|is) " + overview + "(?: (?:of|in|from) " + subject + ")?$"),
];

function normalizeOverviewQuery(question: string): string {
  return question.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/what['’]s/g, "what is").replace(/[-–—]/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/, "")
    .replace(/(?: in (?:bullet points|bullets|a few sentences)| please)+$/, "");
}

export function isOverviewRequest(question: string): boolean {
  const q = normalizeOverviewQuery(question);
  return overviewRequests.some((r) => r.test(q));
}

export function isLibraryOverviewRequest(question: string): boolean {
  const q = normalizeOverviewQuery(question);
  return isOverviewRequest(question) && /\b(?:documents|files|pdfs|library|workspace|these|them|all|everything)\b/.test(q);
}

const knownHeading = /^(?:(?:professional|career|executive|personal|technical|relevant|work|project|academic|core|key|selected|general|general terms|general provisions|payment|expense|travel)\s+)*(?:summary|overview|objective|profile|background|purpose|scope|definitions?|eligibility|coverage|experience|employment(?: history)?|education|qualifications|skills|competencies|projects|certifications|awards|achievements|publications|introduction|findings|results|conclusions?|recommendations?|methods?|limitations|requirements|responsibilities|terms|termination|liability|indemnification|confidentiality|privacy|warranty|pricing|fees|payment|expenses?|reimbursement|deliverables|schedule|compliance|safety|policy|procedures?|contact(?: details| information)?|references)$/i;
const suppressedHeading = /^(?:contact(?: details| information)?|references|table of contents)$/i;
const important = /\b(?:summary|profile|overview|purpose|scope|experience|education|skills|findings|conclusions?|recommendations?|terms|termination|liability|payment|fees|reimbursement|policy|eligibility)\b/i;
const bullet = /^\s*(?:[-*+]\s+|[•●▪◦]\s*|\d+[.)]\s+)/u;
const furniture = /(?:\S+@\S+\.\S+|https?:\/\/|www\.|linkedin\.com\/|github\.com\/|\b(?:phone|mobile|email|address)\s*:|^\+?\d[\d ().-]{7,}\d$|^(?:page\s+)?\d+(?:\s*(?:of|\/)\s*\d+)?$|^©|^all rights reserved|^references available upon request|\.{3,}\s*\d+$)/i;

function heading(line: string): string | undefined {
  if (line.length > 72 || !/\p{L}/u.test(line)) return;
  const label = line.replace(/^#{1,6}\s+|^\*\*|\*\*$|:$/g, "").trim();
  if (knownHeading.test(label) || /^#{1,6}\s+/.test(line) || /^\*\*.+\*\*$/.test(line) ||
      (line.endsWith(":") && label.split(/\s+/).length <= 6) ||
      (/^[\p{Lu}][\p{Lu} &/-]+$/u.test(label) && label.split(/\s+/).length >= 2)) return label;
}

type Candidate = { claim: Claim; order: number; weight: number };

function splitWithinLimit(paragraph: string, maxLen: number): string[] {
  const sentences = paragraph.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}])/u);
  const out: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxLen) {
      out.push(s);
    } else {
      // Fall back to natural line slices within long legal/technical sentences
      // so every quote stays a literal substring of source.body.
      for (const line of s.split("\n")) {
        if (line.trim().length <= maxLen) out.push(line.trim());
      }
    }
  }
  return out;
}

export function summarize(passages: Evidence[]): Result {
  const empty: Result = { mode: "abstain", claims: [] };
  const first = passages[0];
  if (!first || passages.some((p) => p.docId !== first.docId || p.version !== first.version)) return empty;
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let section = "";
  const add = (source: Evidence, quote: string, label = section, table = false) => {
    const text = table ? quote : quote.replace(/\s+/g, " ").replace(bullet, "").trim();
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!text || text.length > 700 || words.length < (label ? 1 : 3) || !/\p{L}{2}/u.test(text)) return;
    if (seen.has(text.toLowerCase())) return;
    seen.add(text.toLowerCase());
    candidates.push({
      claim: { source, text, quote, ...(label && { section: label }) },
      order: candidates.length,
      weight: Math.min(words.length, 24) + (/[.!?]$/.test(text) ? 3 : 0),
    });
  };
  // Parse in document order. A selected quote always comes from one indexed
  // chunk, while its section can continue across chunks and physical pages.
  for (const source of passages) {
    const lines = source.body.split("\n");
    if (lines.length > 1 && isHeader(lines[0]) && lines.slice(1).every((r) =>
      tableCells(r)?.length === tableCells(lines[0])!.length)) {
      const sample = lines.slice(0, Math.min(lines.length, 3)).join("\n");
      add(source, sample, lines[0], true);
      continue;
    }
    let block: string[] = [];
    const flush = () => {
      const paragraph = block.join("\n").trim();
      block = [];
      if (!paragraph || suppressedHeading.test(section)) return;
      for (const sentence of splitWithinLimit(paragraph, 700)) {
        add(source, sentence);
      }
    };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || furniture.test(line)) {
        flush();
        continue;
      }
      const inline = line.match(/^([^:]{2,48}):\s+(.+)$/);
      if (inline && knownHeading.test(inline[1])) {
        flush();
        section = inline[1];
        block.push(inline[2]);
        continue;
      }
      const label = heading(line);
      if (label) {
        flush();
        section = label;
      } else {
        if (bullet.test(line)) flush();
        block.push(raw);
      }
    }
    flush();
  }
  if (!candidates.length) return empty;

  // Allocate the first slots to distinct sections, or pages when there are
  // no headings. Sample the full document when there are many groups.
  const groups = new Map<string, Candidate>();
  for (const c of candidates) {
    const group = c.claim.section?.toLowerCase() ?? "page " + c.claim.source.page;
    const current = groups.get(group);
    if (!current || c.weight > current.weight) groups.set(group, c);
  }
  const sections = [...groups.values()];
  const preferred = sections.filter((c) => important.test(c.claim.section ?? ""));
  const pool = preferred.length >= 5 ? preferred : sections.filter((c) => !preferred.includes(c));
  const selected = preferred.length >= 5 ? [] : [...preferred];
  const count = Math.min(5 - selected.length, pool.length);
  for (let i = 0; i < count; i++) {
    selected.push(pool[Math.round(i * (pool.length - 1) / Math.max(count - 1, 1))]);
  }
  // Include additional substantive candidates for sparse/single-section docs.
  if (selected.length < 3) {
    for (const candidate of [...candidates].sort((a, b) => b.weight - a.weight)) {
      if (!selected.includes(candidate)) selected.push(candidate);
      if (selected.length >= 3) break;
    }
  }
  selected.sort((a, b) => a.order - b.order);
  return { mode: "summary", claims: selected.map((s) => s.claim) };
}

export function summarizeLibrary(passages: Evidence[]): Result {
  if (!passages.length) return { mode: "abstain", claims: [] };
  const byDoc = new Map<string, Evidence[]>();
  for (const p of passages) {
    const list = byDoc.get(p.docId);
    if (list) list.push(p);
    else byDoc.set(p.docId, [p]);
  }
  const docs = [...byDoc.values()].slice(0, 5);
  const claims: Claim[] = [];
  const perDoc = docs.length === 1 ? 5 : docs.length <= 2 ? 2 : 1;
  for (const docPassages of docs) {
    const summary = summarize(docPassages);
    claims.push(...summary.claims.slice(0, perDoc));
  }
  return claims.length ? { mode: "summary", claims } : { mode: "abstain", claims: [] };
}
