/**
 * Read the prices on a supplier invoice (photo or PDF) in the browser, so Add Product can check that every
 * purchase price typed by staff is really on the invoice. Photos: Tesseract.js (same loader as the IMEI reader).
 * PDFs: the PDF's own text (pdf.js); scanned PDFs are rendered and read like a photo.
 */

const TESSERACT_SRC = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const PDFJS_SRC = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";

type TWorker = { recognize: (img: HTMLCanvasElement) => Promise<{ data: { text: string } }> };
type TesseractLib = { createWorker: (lang: string) => Promise<TWorker> };
type PdfPage = { getViewport: (o: { scale: number }) => { width: number; height: number }; getTextContent: () => Promise<{ items: { str: string; transform: number[] }[] }>; render: (o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void> } };
type PdfLib = { GlobalWorkerOptions: { workerSrc: string }; getDocument: (o: { data: ArrayBuffer }) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<PdfPage> }> } };

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { scripts.delete(src); reject(new Error("Could not load the invoice reader. Check the internet connection and try again.")); };
      document.head.appendChild(s);
    });
    scripts.set(src, p);
  }
  return p;
}

let worker: Promise<TWorker> | null = null;
async function ocrWorker(): Promise<TWorker> {
  worker ??= loadScript(TESSERACT_SRC).then(() => {
    const T = (window as unknown as { Tesseract?: TesseractLib }).Tesseract;
    if (!T) throw new Error("Invoice reader failed to start");
    return T.createWorker("eng");
  });
  try { return await worker; } catch (e) { worker = null; throw e; }
}

/** Enlarge and make black-on-white (thermal receipts are faint). */
function toBw(src: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const scale = Math.min(3, Math.max(1, 1800 / Math.max(src.width, 1)));
  const c = document.createElement("canvas");
  c.width = Math.round(src.width * scale); c.height = Math.round(src.height * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height); const d = img.data;
  for (let i = 0; i < d.length; i += 4) { const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 150 ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = g; }
  ctx.putImageData(img, 0, 0);
  return c;
}

async function pdfText(file: Blob): Promise<{ text: string; canvases: HTMLCanvasElement[] }> {
  await loadScript(PDFJS_SRC);
  const lib = (window as unknown as { pdfjsLib?: PdfLib }).pdfjsLib;
  if (!lib) throw new Error("PDF reader failed to start");
  // a worker must come from this site's origin: wrap the CDN worker in a blob URL
  if (!(lib.GlobalWorkerOptions.workerSrc || "").startsWith("blob:")) {
    const code = await (await fetch(PDFJS_WORKER)).text();
    lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  }
  const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  let text = ""; const canvases: HTMLCanvasElement[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, 5); n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    // rebuild lines from the y position of each text piece
    const lines = new Map<number, { x: number; s: string }[]>();
    for (const it of tc.items) { const y = Math.round(it.transform[5] / 3); const l = lines.get(y) ?? []; l.push({ x: it.transform[4], s: it.str }); lines.set(y, l); }
    text += [...lines.entries()].sort((a, b) => b[0] - a[0]).map(([, l]) => l.sort((a, b) => a.x - b.x).map((p) => p.s).join(" ")).join("\n") + "\n";
    if (n <= 3) {
      const vp = page.getViewport({ scale: 2 }); const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
      canvases.push(c);
      await page.render({ canvasContext: c.getContext("2d")!, viewport: vp }).promise;
    }
  }
  return { text, canvases };
}

/** All text on the invoice. */
export async function readInvoiceText(file: Blob): Promise<string> {
  if (file.type === "application/pdf") {
    const { text, canvases } = await pdfText(file);
    if (parseInvoice(text).amounts.length) return text;
    // scanned PDF: no text layer, read the pages as pictures
    const w = await ocrWorker(); let t = "";
    for (const c of canvases) t += (await w.recognize(toBw(c))).data.text + "\n";
    return t;
  }
  const [w, bmp] = await Promise.all([ocrWorker(), createImageBitmap(file)]);
  return (await w.recognize(toBw(bmp))).data.text;
}

export type InvoicePrices = {
  /** price of each item line (repeated for quantity > 1), e.g. "¥52,800x1 ¥52,800" → 52800 */
  items: number[];
  /** every yen amount on the invoice (items, subtotal, total …) */
  amounts: number[];
};

const AMOUNT = /[¥￥\\]?\s*(\d{1,3}(?:[,.，]\d{3})+)(?![\d,.])|[¥￥]\s*(\d{3,7})(?!\d)/g;
const num = (s: string) => Number(s.replace(/[,.，]/g, ""));

export function parseInvoice(text: string): InvoicePrices {
  const items: number[] = []; const amounts: number[] = [];
  const half = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[×Ｘｘ]/g, "x");
  for (const line of half.split(/\n/)) {
    const vals = [...line.matchAll(AMOUNT)].map((m) => num(m[1] ?? m[2] ?? "")).filter((v) => v >= 100 && v <= 5_000_000);
    if (!vals.length) continue;
    amounts.push(...vals);
    const q = /x\s*(\d{1,2})\b/i.exec(line);
    if (q) {
      const qty = Number(q[1]) || 1; const total = vals[vals.length - 1];
      const unit = vals.length > 1 && vals[0] * qty === total ? vals[0] : qty > 1 && total % qty === 0 ? total / qty : total;
      for (let k = 0; k < Math.min(qty, 50); k++) items.push(unit);
    }
  }
  return { items, amounts };
}

/**
 * Which entered purchase prices are on the invoice. Each item line can be used once
 * (two phones at ¥52,800 need two ¥52,800 lines). Invoices without "price x quantity" lines fall back to "the amount appears".
 */
export function matchPrices(prices: number[], inv: InvoicePrices): boolean[] {
  if (inv.items.length) {
    const left = [...inv.items];
    return prices.map((p) => { const i = left.indexOf(p); if (i < 0) return false; left.splice(i, 1); return true; });
  }
  return prices.map((p) => inv.amounts.includes(p));
}

export const yenList = (xs: number[]) => {
  const c = new Map<number, number>(); xs.forEach((x) => c.set(x, (c.get(x) ?? 0) + 1));
  return [...c.entries()].sort((a, b) => a[0] - b[0]).map(([v, n]) => `¥${v.toLocaleString("ja-JP")}${n > 1 ? ` ×${n}` : ""}`).join(", ");
};
