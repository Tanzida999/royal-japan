import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type TrackEvent = { at: string; status: string; detail: string; office: string; area: string };
export type TrackResult = {
  number: string;
  state: "delivered" | "moving" | "problem" | "not_found" | "unsupported" | "error";
  latest: string;      // latest status in Japanese, as Japan Post writes it
  latestEn: string;    // short English label for staff
  at: string;          // time of the latest event (JST, as shown by Japan Post)
  place: string;
  events: TrackEvent[];
};

// Japan Post wording → what staff need to know
const EN: [RegExp, string, TrackResult["state"]][] = [
  [/お届け済み|配達完了|お届け先にお届け/, "Delivered", "delivered"],
  [/持ち戻り|保管|ご不在|不在/, "Not home — kept at post office", "problem"],
  [/返送|差出人/, "Returning to sender", "problem"],
  [/調査|事故|破損|転送不能|あて所に尋ねあたりません|受取拒否|拒否/, "Problem — call the post office", "problem"],
  [/配達中|持出/, "Out for delivery", "moving"],
  [/到着/, "Arrived at delivery post office", "moving"],
  [/中継|発送|通過|国際交換局|輸送/, "On the way", "moving"],
  [/引受/, "Accepted by Japan Post", "moving"],
];

function clean(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

async function japanPost(number: string): Promise<TrackResult> {
  const url = `https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1=${encodeURIComponent(number)}&searchKind=S002&locale=ja`;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (RoyalJapan stock app; parcel status)", "accept-language": "ja" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Japan Post answered ${res.status}`);
  const html = await res.text();
  const base = { number, events: [] as TrackEvent[], at: "", place: "" };
  if (/お問い合わせ番号が見つかりません/.test(html)) {
    return { ...base, state: "not_found", latest: "お問い合わせ番号が見つかりません", latestEn: "Number not found at Japan Post — check the number" };
  }
  const table = /<table[^>]*summary="履歴情報"[^>]*>([\s\S]*?)<\/table>/.exec(html)?.[1] ?? "";
  // each event: date | status | detail | office (+ postcode on the next row) | prefecture
  // a cell may not run into the next cell (the postcode sits in its own row under the office)
  const C = "<td[^>]*>((?:(?!<\\/?td)[\\s\\S])*?)<\\/td>\\s*";
  const rowRe = new RegExp(`<tr>\\s*${C}${C}${C}${C}${C}<\\/tr>`, "g");
  const events: TrackEvent[] = [];
  for (const m of table.matchAll(rowRe)) {
    const at = clean(m[1]);
    if (!/^\d{4}\/\d{2}\/\d{2}/.test(at)) continue;
    events.push({ at, status: clean(m[2]), detail: clean(m[3]), office: clean(m[4]), area: clean(m[5]) });
  }
  if (!events.length) return { ...base, state: "error", latest: "", latestEn: "Could not read Japan Post's page — open Track" };
  const last = events[events.length - 1];
  const text = `${last.status} ${last.detail}`;
  const hit = EN.find(([re]) => re.test(text));
  return { number, events, at: last.at, place: [last.office, last.area].filter(Boolean).join(", "), latest: last.status, latestEn: hit?.[1] ?? last.status, state: hit?.[2] ?? "moving" };
}

/** Live status of a parcel. Japan Post (incl. EMS) is read from Japan Post's own tracking page; others: use the Track link. */
export const trackParcels = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    items: z.array(z.object({ carrier: z.string().max(30).nullable(), number: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{4,40}$/) })).max(40),
  }).parse(d))
  .handler(async ({ data }) => {
    const out: TrackResult[] = [];
    for (const it of data.items) {
      const number = it.number.replace(/-/g, "");
      if (it.carrier !== "Japan Post" && it.carrier !== "EMS") {
        out.push({ number: it.number, state: "unsupported", latest: "", latestEn: "Open Track for the status", at: "", place: "", events: [] });
        continue;
      }
      try { out.push(await japanPost(number)); }
      catch (e) { out.push({ number, state: "error", latest: "", latestEn: `Japan Post did not answer (${e instanceof Error ? e.message : "error"})`, at: "", place: "", events: [] }); }
    }
    return out;
  });
