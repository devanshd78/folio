import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { Problem, type Passage } from './store.ts';

function readPdf(bytes: Buffer): Promise<string> {
  if (!bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))) throw new Problem(422,'This file does not contain a PDF header.');
  return new Promise((resolve,reject) => {
    const proc = spawn('pdftotext',['-layout','-enc','UTF-8','-','-'],{stdio:['pipe','pipe','ignore']});
    const blocks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => proc.kill('SIGKILL'),25000);
    proc.stdout.on('data',(block:Buffer) => {
      size += block.length;
      if (size>3000000) proc.kill('SIGKILL'); else blocks.push(block);
    });
    proc.on('error',() => { clearTimeout(timer); reject(new Problem(503,'PDF extraction requires Poppler. The Docker image includes it.')); });
    proc.on('close',code => {
      clearTimeout(timer);
      if (code!==0) reject(new Problem(422,'The PDF is locked, damaged, or exceeds the extraction limit.'));
      else resolve(Buffer.concat(blocks).toString('utf8'));
    });
    proc.stdin.on('error',() => {});
    proc.stdin.end(bytes);
  });
}

export function chunkPages(pages: string[]): Passage[] {
  const chunks: Passage[] = [];
  pages.forEach((page,index) => {
    let buffer: string[] = [], length = 0;
    const flush = () => {
      const body = buffer.join('\n').trim();
      if (body) chunks.push({page:index+1, body});
    };
    for (const raw of page.split(/\r?\n/)) {
      const line = raw.trimEnd().slice(0,100000);
      // Physical lines retain table spacing. Split unusually long paragraphs at word boundaries.
      for (const part of line.match(/.{1,600}(?:\s+|$)|.{1,600}/gu) ?? ['']) {
        if (length + part.length > 1400 && buffer.length) {
          flush();
          buffer = buffer.filter(x=>x.trim()).slice(-1);
          length = buffer.join('').length;
        }
        buffer.push(part); length+=part.length+1;
      }
    }
    flush();
  });
  return chunks;
}
export async function parseFile(name:string, bytes:Buffer) {
  const ext = extname(name).toLowerCase();
  if (!['.pdf','.txt','.md'].includes(ext)) throw new Problem(415,'Choose a PDF, TXT or Markdown file.');
  let text: string;
  if (ext==='.pdf') text=await readPdf(bytes);
  else {
    try { text=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { throw new Problem(422,'Text documents must use UTF-8.'); }
    if (text.includes('\u0000')) throw new Problem(422,'Choose a text document.');
  }
  const pages=text.replace(/\f\s*$/,'').split('\f');
  if (pages.length>500 || text.length>1500000) throw new Problem(422,'Use files under 500 pages and 1.5 million extracted characters.');
  const chunks=chunkPages(pages);
  if (!chunks.length) throw new Problem(422,'No selectable text found. Run OCR on scanned pages before uploading.');
  return {pages:pages.length,chunks};
}
