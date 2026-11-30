import { isValidImei, toHalfWidth } from "@/lib/imei-scan";

/**
 * Read IMEI 1 and IMEI 2 from a photo or screenshot of the phone's IMEI screen
 * (iPhone Settings → General → About, Android Settings → About phone, or *#06#).
 * Text recognition runs in the browser (Tesseract.js, loaded from the CDN the first time it is used).
 * Only 15-digit numbers with a correct IMEI check digit are accepted, so OCR mistakes are rejected.
 */

const TESSERACT_SRC = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";

type TWorker = { recognize: (img: HTMLCanvasElement) => Promise<{ data: { text: string } }>; setParameters: (p: Record<string, string>) => Promise<unknown> };
type TesseractLib = { createWorker: (lang: string) => Promise<TWorker> };

let lib: Promise<TesseractLib> | null = null;
let worker: Promise<TWorker> | null = null;

function loadLib(): Promise<TesseractLib> {
  const w = window as unknown as { Tesseract?: TesseractLib };
  if (w.Tesseract) return Promise.resolve(w.Tesseract);
  lib ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TESSERACT_SRC;
    s.async = true;
    s.onload = () => (w.Tesseract ? resolve(w.Tesseract) : reject(new Error("Text reader failed to start")));
    s.onerror = () => { lib = null; reject(new Error("Could not load the text reader. Check the internet connection and try again.")); };
    document.head.appendChild(s);
  });
  return lib;
}

async function getWorker() {
  worker ??= loadLib().then(async (T) => {
    const w = await T.createWorker("eng");
    await w.setParameters({ tessedit_char_whitelist: "0123456789IMEImei: " });
    return w;
  });
  try { return await worker; } catch (e) { worker = null; throw e; }
}

/** Load the photo, enlarge it, make it black text on white (dark-mode screenshots are inverted). */
async function prepare(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(3, Math.max(1, 1800 / Math.max(bmp.width, 1)));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const dark = sum / (d.length / 4) < 110;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (dark) g = 255 - g;
    g = g < 150 ? 0 : 255; // strong contrast
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** All valid IMEIs in some text, in order. iPhone shows "35 448525 501236 6" (spaces), Android shows 15 digits. */
export function imeisFromText(text: string): string[] {
  const t = toHalfWidth(text).replace(/[Oo]/g, "0").replace(/[|]/g, "1").replace(/[A-Za-z]+\d*/g, " ");
  const found: string[] = [];
  for (const line of t.split(/\n/)) {
    // tokens of digits; an IMEI may be split by spaces ("35 448525 501236 6") or two IMEIs may share a line
    const tokens = line.match(/\d+/g) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      let digits = "";
      for (let j = i; j < tokens.length && digits.length < 15; j++) {
        digits += tokens[j];
        if (digits.length === 15 && isValidImei(digits)) { found.push(digits); i = j; break; }
        if (digits.length === 30 && isValidImei(digits.slice(0, 15)) && isValidImei(digits.slice(15))) { found.push(digits.slice(0, 15), digits.slice(15)); i = j; break; }
      }
      const one = tokens[i] ?? "";
      if (one.length === 30 && isValidImei(one.slice(0, 15)) && isValidImei(one.slice(15))) found.push(one.slice(0, 15), one.slice(15));
    }
  }
  return [...new Set(found)];
}

export type OcrResult = { imeis: string[]; text: string };

export async function readImeisFromPhoto(file: Blob): Promise<OcrResult> {
  const [w, canvas] = await Promise.all([getWorker(), prepare(file)]);
  const { data } = await w.recognize(canvas);
  return { imeis: imeisFromText(data.text), text: data.text };
}

export const OCR_HELP = "Take a clear photo of Settings → General → About (iPhone) or Settings → About phone (Android) so IMEI and IMEI2 are sharp and fill most of the picture. Screenshots work best.";
