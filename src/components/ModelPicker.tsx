import { forwardRef, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Search, X } from "lucide-react";
import { db } from "@/lib/catalog";
import { toHalfWidth } from "@/lib/imei-scan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type PickerModel = { id: string; brand: string; model: string; sort?: number | null; category_id?: string | null };
type Category = { id: string; name: string; kind?: string; active?: boolean };

const RECENT_KEY = "rj-recent-models";
function readRecent(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 8) : []; } catch { return []; }
}
function pushRecent(id: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 8))); } catch { /* private mode */ }
}

const norm = (s: string) => toHalfWidth(s).toLowerCase().replace(/[\s\-_()（）]+/g, "");
const words = (s: string) => toHalfWidth(s).toLowerCase().split(/\s+/).filter(Boolean);

/** Search models by any part: "15 pro", "15pro", "s24", "pixel 9", "xperia 10". Newest models first. */
export function searchModels(models: PickerModel[], query: string, brand = "", limit = 40) {
  const q = query.trim();
  const ws = words(q), compact = norm(q);
  return models
    .filter((m) => !brand || m.brand === brand)
    .map((m) => {
      const full = `${m.brand} ${m.model}`;
      const n = norm(full), nm = norm(m.model);
      let score = 0;
      if (!q) score = 1;
      else if (nm === compact || n === compact) score = 100;
      else if (nm.startsWith(compact)) score = 80;
      else if (n.includes(compact)) score = 60;
      else if (ws.every((w) => n.includes(norm(w)))) score = 40;
      return { m, score, extra: q ? n.length - compact.length : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.extra - b.extra || (b.m.sort ?? 0) - (a.m.sort ?? 0) || a.m.model.localeCompare(b.m.model))
    .slice(0, limit)
    .map((x) => x.m);
}

// model words → the brand that makes them (stops "Apple Reno 13 A" / "Apple Galaxy …")
const FAMILY: [RegExp, string][] = [
  [/\b(iphone|ipad|macbook|imac|airpods|apple watch|mac mini)\b/i, "Apple"],
  [/\b(galaxy)\b/i, "Samsung"], [/\b(pixel)\b/i, "Google"], [/\b(xperia)\b/i, "Sony"], [/\b(aquos)\b/i, "Sharp"],
  [/\b(reno|find x|oppo)\b/i, "OPPO"], [/\b(redmi|poco|xiaomi|mi \d)\b/i, "Xiaomi"], [/\b(arrows)\b/i, "Fujitsu"],
  [/\b(digno|torque|basio|kyocera)\b/i, "Kyocera"], [/\b(zenfone|rog phone)\b/i, "ASUS"], [/\b(moto|razr)\b/i, "Motorola"],
  [/\b(nothing phone)\b/i, "Nothing"], [/\b(nintendo switch|switch oled|switch 2)\b/i, "Nintendo"], [/\b(playstation|ps5|ps4)\b/i, "Sony"],
  [/\b(surface)\b/i, "Microsoft"], [/\b(thinkpad|lenovo)\b/i, "Lenovo"], [/\b(huawei|nova \d|p\d0 )\b/i, "Huawei"],
];
export function brandFromModel(model: string) { return FAMILY.find(([re]) => re.test(model))?.[1] ?? ""; }
/** Tidy a typed model: drop the brand at the start ("LG Lg Style" → "Style"), single spaces, "5 th" → "5th". */
export function cleanModelName(brand: string, model: string) {
  let m = model.trim().replace(/\s+/g, " ").replace(/(\d) (st|nd|rd|th)\b/gi, "$1$2");
  const b = brand.trim();
  if (b && m.toLowerCase().startsWith(b.toLowerCase() + " ")) m = m.slice(b.length + 1);
  // typed all in small letters ("galaxy z fold 7") → "Galaxy Z Fold 7"; iPhone/iPad/iPod kept the Apple way
  const fixed: Record<string, string> = { iphone: "iPhone", ipad: "iPad", ipod: "iPod", imac: "iMac", macbook: "MacBook", airpods: "AirPods" };
  m = m.split(" ").map((w) => fixed[w.toLowerCase()] ?? (/^[a-z]/.test(w) && w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
  return m;
}

function guessCategory(categories: Category[], brand: string, model: string, current: string) {
  if (current) return current;
  const t = `${brand} ${model}`.toLowerCase();
  const by = (name: RegExp) => categories.find((c) => name.test(c.name.toLowerCase()))?.id ?? "";
  if (/ipad|tab|pad\b/.test(t)) return by(/tablet|ipad/);
  if (/macbook|thinkpad|laptop|surface|dynabook|vaio|lets ?note/.test(t)) return categories.find((c) => c.kind === "computer")?.id ?? "";
  if (/iphone/.test(t)) return by(/iphone/);
  return by(/android/) || categories[0]?.id || "";
}

type Props = {
  models: PickerModel[];
  categories: Category[];
  categoryId?: string;
  value: string;
  onChange: (m: PickerModel | null) => void;
  highlight?: boolean;
  /** compact = one line with a dropdown (for tables) */
  compact?: boolean;
};

/**
 * Quick model picker for staff: type a few letters or tap a brand, tap the model.
 * If the model is missing, staff can add it right here (it goes into the shared model list).
 */
export const ModelPicker = forwardRef<HTMLInputElement, Props>(function ModelPicker(
  { models, categories, categoryId = "", value, onChange, highlight, compact },
  ref,
) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [brand, setBrand] = useState("");
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<{ text: string; brand: string; model: string; category: string; manual: boolean } | null>(null);
  const [pickBrand, setPickBrand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [recentIds, setRecentIds] = useState<string[]>(() => (typeof window === "undefined" ? [] : readRecent()));

  // Most stock is phones: with no category chosen, computer models are hidden (they show when a computer category is picked,
  // or when a typed search only matches computers).
  const computerCats = useMemo(() => new Set(categories.filter((c) => c.kind === "computer").map((c) => c.id)), [categories]);
  const scoped = useMemo(
    () => (categoryId ? models.filter((m) => m.category_id === categoryId) : models.filter((m) => !m.category_id || !computerCats.has(m.category_id))),
    [models, categoryId, computerCats],
  );
  const brands = useMemo(() => {
    const count = new Map<string, number>();
    for (const m of scoped) count.set(m.brand, (count.get(m.brand) ?? 0) + 1);
    // the brands the shops sell most come first, then the rest by number of models
    const TOP = ["Apple", "Samsung", "Google", "Sony", "Sharp", "OPPO", "Xiaomi", "Motorola", "Nothing"];
    const rank = (b: string) => { const i = TOP.indexOf(b); return i < 0 ? TOP.length : i; };
    return [...count.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1]).map(([b]) => b);
  }, [scoped]);
  const results = useMemo(() => {
    const r = searchModels(scoped, q, brand, compact ? 12 : 300);
    // typed something that is only a computer (e.g. "omen", "thinkpad") with no category chosen: still find it
    return r.length || !q.trim() || categoryId ? r : searchModels(models, q, brand, compact ? 12 : 300);
  }, [scoped, models, q, brand, compact, categoryId]);
  const selected = models.find((m) => m.id === value) ?? null;
  const activeCats = categories.filter((c) => c.active !== false);

  function pick(m: PickerModel) { pushRecent(m.id); setRecentIds(readRecent()); onChange(m); setQ(""); setOpen(false); setAdding(null); setError(""); setShowAll(false); }
  const recent = recentIds.map((id) => scoped.find((m) => m.id === id)).filter((m): m is PickerModel => Boolean(m));
  const browsing = !q.trim() && !brand; // nothing typed and no brand: don't dump the whole list
  const LIMIT = 12;
  const shownResults = showAll ? results : results.slice(0, LIMIT);

  // "oppo reno 13 a" → brand OPPO + model "Reno 13 A"; "galaxy s25" → Samsung (from the model family)
  function parseTyped(text: string, keepBrand?: string) {
    const t = text.trim().replace(/\s+/g, " ");
    const allBrands = [...new Set([...brands, ...models.map((m) => m.brand)])].sort((a, b) => b.length - a.length);
    const lead = allBrands.find((b) => t.toLowerCase() === b.toLowerCase() || t.toLowerCase().startsWith(b.toLowerCase() + " "));
    const model = lead ? t.slice(lead.length).trim() : t;
    const b = keepBrand || lead || brandFromModel(t) || brand || "";
    return { brand: b, model };
  }
  function startAdd() {
    const text = q.trim();
    const { brand: b, model } = parseTyped(text);
    setAdding({ text, brand: b, model, category: guessCategory(activeCats, b, model, categoryId), manual: false });
    setPickBrand(!b);
    setError("");
  }
  function onTyped(text: string) {
    if (!adding) return;
    const { brand: b, model } = parseTyped(text, adding.manual ? adding.brand : undefined);
    setAdding({ ...adding, text, brand: b, model, category: adding.category || guessCategory(activeCats, b, model, categoryId) });
  }

  async function saveNew() {
    if (!adding) return;
    setBusy(true); setError("");
    const brandName = brands.find((x) => x.toLowerCase() === adding.brand.trim().toLowerCase()) ?? adding.brand.trim();
    const { data, error: e } = await db.rpc("add_model", { _brand: brandName, _model: cleanModelName(brandName, adding.model), _category_id: adding.category || null });
    setBusy(false);
    if (e) return setError(/add_model/.test(e.message) ? "Ask the owner to run the latest database update first." : e.message);
    await qc.invalidateQueries({ queryKey: ["models"] });
    pick(data as PickerModel);
  }

  const suggested = adding ? brandFromModel(adding.model) : "";
  const wrongBrand = Boolean(adding && suggested && adding.brand.trim() && suggested.toLowerCase() !== adding.brand.trim().toLowerCase());
  const finalModel = adding ? cleanModelName(adding.brand, adding.model) : "";
  const preview = adding ? `${adding.brand.trim()} ${finalModel}`.trim() : "";
  const twin = adding && finalModel ? models.find((m) => `${m.brand}${m.model}`.toLowerCase().replace(/[\s-]+/g, "") === preview.toLowerCase().replace(/[\s-]+/g, "")) : undefined;
  const ready = Boolean(adding && adding.brand.trim() && finalModel && adding.category && !twin);
  const addForm = adding && (
    <div className="space-y-3 rounded-xl border-2 border-primary/40 bg-primary/5 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">New model</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(null)}><X />Close</Button>
      </div>
      <Input autoFocus aria-label="New model name" className="h-12 text-base" placeholder="Type the full name: OPPO Reno 13 A, Galaxy S25, iPhone 17 Pro…" value={adding.text}
        onChange={(e) => onTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && ready) { e.preventDefault(); void saveNew(); } }} />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Brand</span>
        {adding.brand.trim()
          ? <button type="button" className="rounded-full bg-primary px-3 py-1 font-semibold text-primary-foreground" onClick={() => setPickBrand(!pickBrand)}>{adding.brand} ✎</button>
          : <span className="font-semibold text-amber-700">pick one ↓</span>}
        {!pickBrand && adding.brand.trim() && <button type="button" className="text-xs text-primary underline" onClick={() => setPickBrand(true)}>change</button>}
      </div>
      {(pickBrand || !adding.brand.trim()) && (
        <div className="space-y-2 rounded-lg bg-background p-2">
          <div className="flex flex-wrap gap-1.5">
            {brands.slice(0, 16).map((b) => (
              <Button key={b} type="button" size="sm" variant={adding.brand.toLowerCase() === b.toLowerCase() ? "default" : "outline"}
                onClick={() => { setAdding({ ...adding, brand: b, manual: true, category: guessCategory(activeCats, b, adding.model, "") || adding.category }); setPickBrand(false); }}>{b}</Button>
            ))}
          </div>
          <Input aria-label="Other brand" placeholder="Other brand…" list="model-picker-brands" className="h-10"
            onKeyDown={(e) => { const v = (e.target as HTMLInputElement).value.trim(); if (e.key === "Enter" && v) { e.preventDefault(); setAdding({ ...adding, brand: v, manual: true }); setPickBrand(false); } }}
            onBlur={(e) => { const v = e.target.value.trim(); if (v) { setAdding({ ...adding, brand: v, manual: true }); setPickBrand(false); } }} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <span className="mr-1 text-muted-foreground">Type</span>
        {activeCats.map((c) => <Button key={c.id} type="button" size="sm" variant={adding.category === c.id ? "default" : "outline"} onClick={() => setAdding({ ...adding, category: c.id })}>{c.name}</Button>)}
      </div>
      <datalist id="model-picker-brands">{[...new Set(models.map((m) => m.brand))].map((b) => <option key={b} value={b} />)}</datalist>

      {wrongBrand && (
        <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">
          {finalModel} is a <strong>{suggested}</strong> phone, not {adding.brand}.{" "}
          <button type="button" className="font-semibold text-primary underline" onClick={() => setAdding({ ...adding, brand: suggested, manual: true })}>Use {suggested}</button>
        </p>
      )}
      {twin ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
          <span>Already in the list:</span>
          <Button type="button" size="sm" onClick={() => pick(twin)}>Use {twin.brand} {twin.model}</Button>
        </div>
      ) : finalModel ? (
        <p className="text-sm">Will be saved as <strong>{preview}</strong></p>
      ) : null}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!twin && (
        <Button type="button" className="h-12 w-full sm:w-auto" disabled={busy || !ready} onClick={() => void saveNew()}>
          {busy ? "Saving…" : ready ? `Save “${preview}” & use it` : !finalModel ? "Type the model name" : !adding.brand.trim() ? "Pick the brand" : "Pick the type"}
        </Button>
      )}
    </div>
  );

  const searchBox = (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={ref}
        aria-label="Search model"
        className={`h-12 pl-9 text-base ${highlight ? "ring-2 ring-amber-400" : ""}`}
        placeholder={selected && compact ? `${selected.brand} ${selected.model}` : "Type the model: 15 pro, s24, pixel 9…"}
        value={q}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onBlur={() => compact && setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setAdding(null); }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (results[0] && q.trim()) pick(results[0]); } if (e.key === "Escape") setOpen(false); }}
      />
    </div>
  );

  const noMatch = q.trim() && results.length === 0;
  const addButton = (
    <Button type="button" variant={noMatch ? "default" : "outline"} className="h-auto min-h-12 justify-start whitespace-normal text-left" onMouseDown={(e) => e.preventDefault()} onClick={startAdd}>
      <Plus /> {q.trim() ? `Model not here? Add "${q.trim()}"` : "Model not in the list? Add it"}
    </Button>
  );

  if (compact) {
    return (
      <div className="relative min-w-48">
        {searchBox}
        {open && !adding && (
          <div className="absolute z-30 mt-1 max-h-72 w-72 overflow-auto rounded-md border bg-popover p-1 shadow-lg">
            {results.map((m) => (
              <button key={m.id} type="button" className={`block w-full rounded px-2 py-2 text-left text-sm hover:bg-muted ${m.id === value ? "bg-primary/10 font-semibold" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}>
                {m.model} <span className="text-xs text-muted-foreground">{m.brand}</span>
              </button>
            ))}
            {noMatch && <p className="px-2 py-1 text-xs text-muted-foreground">No model found.</p>}
            <div className="p-1">{addButton}</div>
          </div>
        )}
        {adding && <div className="absolute z-30 mt-1 w-[min(36rem,90vw)] rounded-md bg-popover shadow-lg">{addForm}</div>}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {selected && !open ? (
        <div className={`flex items-center gap-2 rounded-lg border bg-card p-3 ${highlight ? "ring-2 ring-amber-400" : ""}`}>
          <div className="mr-auto">
            <div className="text-xs text-muted-foreground">{selected.brand}</div>
            <div className="text-lg font-semibold">{selected.model}</div>
          </div>
          <Button type="button" variant="outline" onClick={() => { setOpen(true); setBrand(selected.brand); }}>Change</Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Clear model" onClick={() => { onChange(null); setOpen(true); }}><X /></Button>
        </div>
      ) : (
        <>
          {!adding && searchBox}
          {!adding && <div className="flex gap-2 overflow-x-auto pb-1">
            <Button type="button" size="sm" variant={brand === "" ? "default" : "outline"} onClick={() => setBrand("")}>All</Button>
            {brands.map((b) => <Button key={b} type="button" size="sm" variant={brand === b ? "default" : "outline"} className="shrink-0" onClick={() => { setBrand(brand === b ? "" : b); setShowAll(false); }}>{b}</Button>)}
          </div>}
          {adding ? addForm : browsing ? (
            <div className="space-y-2">
              {recent.length > 0 ? (
                <>
                  <p className="text-xs font-medium text-muted-foreground">Recently used</p>
                  <div className="flex flex-wrap gap-2">
                    {recent.map((m) => (
                      <Button key={m.id} type="button" size="sm" variant={m.id === value ? "default" : "outline"} className="h-10" onClick={() => pick(m)}>
                        {m.model} <span className="text-xs opacity-70">{m.brand}</span>
                      </Button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Scan the IMEI (the model fills in by itself), type a few letters, or tap a brand.</p>
              )}
              {addButton}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {shownResults.map((m) => (
                  <Button key={m.id} type="button" size="sm" variant={m.id === value ? "default" : "outline"} className="h-10" onClick={() => pick(m)}>
                    {m.model}{!brand && <span className="text-xs opacity-70">{m.brand}</span>}
                  </Button>
                ))}
              </div>
              {!showAll && results.length > LIMIT && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(true)}>Show all {brand || "matching"} models ({results.length})</Button>
              )}
              {addButton}
            </div>
          )}
          {selected && <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Keep {selected.brand} {selected.model}</Button>}
        </>
      )}
    </div>
  );
});
