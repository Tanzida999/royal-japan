import { normalizeScan } from "@/lib/imei-scan";
import { pageMeta } from "@/lib/metadata";
import { useCurrentShop, settingsQuery } from "@/lib/shop-context";
import { ShopSelect } from "@/components/ShopSelect";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { meQuery, PRODUCT_SELECT, shopsQuery, type ProductRow } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/_authenticated/stock-check")({
  head: () => pageMeta("Stock Check — Mobile Shop Manager", "Reconcile scanned shelf phones against current shop inventory."),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.role !== "owner") throw redirect({ to: "/sell" });
  },
  component: StockCheck,
});

type Wrong = { code: string; reason: string };

const saveKey = (shop: string) => `rj-stockcheck-${shop}-${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}`;
type Saved = { found: string[]; wrong: Wrong[]; finished: boolean };
function loadSaved(shop: string): Saved {
  try { const x = JSON.parse(localStorage.getItem(saveKey(shop)) ?? "null"); if (x && Array.isArray(x.found)) return { found: x.found, wrong: x.wrong ?? [], finished: Boolean(x.finished) }; } catch { /* ignore */ }
  return { found: [], wrong: [], finished: false };
}

function StockCheck() {
  const { data: shops = [] } = useQuery(shopsQuery);
  const { shopId: shop, setShopId: setShop } = useCurrentShop();
  const [code, setCode] = useState("");
  const [found, setFound] = useState<string[]>([]);
  const [wrong, setWrong] = useState<Wrong[]>([]);
  const [finished, setFinished] = useState(false);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  // today's progress for this shop is kept on this device, so a reload or a locked phone does not lose the count
  useEffect(() => { const x = loadSaved(shop); setFound(x.found); setWrong(x.wrong); setFinished(x.finished); setLast(null); setCode(""); ref.current?.focus(); }, [shop]);
  useEffect(() => { if (!shop) return; try { localStorage.setItem(saveKey(shop), JSON.stringify({ found, wrong, finished })); } catch { /* ignore */ } }, [shop, found, wrong, finished]);

  // phones that can be on the shelf: in stock, in repair, in transit (sold phones are looked up one by one when scanned)
  const { data: all = [] } = useQuery({
    queryKey: ["stock-check-products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select(PRODUCT_SELECT).in("status", ["in_stock", "in_repair", "in_transit"]).range(0, 4999);
      if (error) throw error;
      return data as unknown as ProductRow[];
    },
  });

  const expected = all.filter((p) => p.current_shop_id === shop && (p.status === "in_stock" || p.status === "in_repair"));
  const transit = all.filter((p) => p.status === "in_transit" && (p.current_shop_id === shop));
  const missing = expected.filter((p) => !found.includes(p.id));
  const name = (p: ProductRow) => `${p.models?.brand} ${p.models?.model} ${p.storage} ${p.color}`;
  const imei2 = (p: ProductRow) => (p as ProductRow & { imei2?: string | null }).imei2 ?? null;

  async function scan(e: React.FormEvent) {
    e.preventDefault();
    const q = normalizeScan(code);
    setCode("");
    if (!q) return;
    let p = all.find((x) => x.product_code === q || x.imei === q || imei2(x) === q);
    if (!p) {
      // IMEI 2 or a code not in the shelf list: ask the database
      const { data } = await supabase.rpc("lookup_product" as never, { _code: q } as never) as { data: { product_code: string }[] | null };
      p = all.find((x) => x.product_code === data?.[0]?.product_code);
    }
    if (!p) {
      // not on a shelf list: sold, or not in the system at all
      const { data } = await supabase.rpc("lookup_product" as never, { _code: q } as never) as { data: { product_code: string; status: string; model: string; shop: string | null }[] | null };
      const hit = data?.[0];
      if (hit) {
        setWrong((w) => [{ code: hit.product_code, reason: `${hit.status === "sold" ? "Sold" : hit.status.replace("_", " ")} — ${hit.model}` }, ...w]);
        return setLast({ ok: false, text: `WRONG: ${hit.product_code} is ${hit.status === "sold" ? "sold" : hit.status.replace("_", " ")}` });
      }
      setWrong((w) => [{ code: q, reason: "Not in system" }, ...w]);
      return setLast({ ok: false, text: `WRONG: ${q} not in system` });
    }
    if (found.includes(p.id)) return setLast({ ok: true, text: `Already scanned: ${p.product_code}` });
    if (p.status === "in_transit") {
      setWrong((w) => [{ code: p.product_code, reason: `In transit — ${name(p)}` }, ...w]);
      return setLast({ ok: false, text: `WRONG: ${p.product_code} is in transit` });
    }
    if (p.current_shop_id !== shop) {
      setWrong((w) => [{ code: p.product_code, reason: `Belongs to ${p.shops?.name} — ${name(p)}` }, ...w]);
      return setLast({ ok: false, text: `WRONG: ${p.product_code} belongs to ${p.shops?.name}` });
    }
    setFound((f) => [...f, p.id]);
    setLast({ ok: true, text: `FOUND: ${p.product_code} ${name(p)}${p.status === "in_repair" ? " (in repair)" : ""}` });
  }

  function reset(s: string) {
    if (s === shop && (found.length || wrong.length) && !window.confirm("Start the count again from zero?")) return;
    try { localStorage.removeItem(saveKey(s)); } catch { /* ignore */ }
    setShop(s);
    setFound([]);
    setWrong([]);
    setFinished(false);
    setLast(null);
    setTimeout(() => ref.current?.focus(), 0);
  }

  const notYet = expected.length - found.filter((id) => expected.some((p) => p.id === id)).length;
  return (
    <div className="space-y-4">
      <div className="page-toolbar">
        <h1 className="mr-auto text-2xl font-bold">Stock Check</h1>
        <select className="field w-full sm:w-56" value={shop} onChange={(e) => { setShop(e.target.value); }}>
          <option value="">Pick a shop</option>
          {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {shop && <Button variant="outline" onClick={() => reset(shop)}>Start over</Button>}
      </div>

      {shop && (
        <>
          <p className="text-sm text-muted-foreground">
            {finished
              ? "Count finished. Phones not scanned are listed as missing."
              : found.length === 0 && wrong.length === 0
                ? `Scan every phone on the shelf (${expected.length} expected, including phones in repair). The count is saved on this device until you finish.`
                : "Counting… keep scanning. Tap Finish count when every phone on the shelf is scanned."}
          </p>
          <div className="grid grid-cols-3 gap-3">
            <Count title="FOUND" n={found.length} of={expected.length} cls="text-primary" />
            {finished
              ? <Count title="MISSING" n={missing.length} cls={missing.length ? "text-destructive" : "text-emerald-700"} />
              : <Count title="NOT SCANNED YET" n={notYet} cls="text-muted-foreground" />}
            <Count title="WRONG" n={wrong.length} cls={wrong.length ? "text-destructive" : ""} />
          </div>
          <form onSubmit={(e) => void scan(e)} className="rounded-xl border bg-card p-4">
            <Label htmlFor="sc" className="text-lg font-bold">Scan phone</Label>
            <Input id="sc" ref={ref} autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Product code or IMEI, then Enter" className="mt-2 h-14 text-xl" />
            {last && (
              <p className={`mt-2 text-lg font-semibold ${last.ok ? "text-primary" : "text-destructive"}`}>{last.text}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {!finished
                ? <Button type="button" disabled={!found.length} onClick={() => setFinished(true)}>Finish count</Button>
                : <Button type="button" variant="outline" onClick={() => setFinished(false)}>Continue counting</Button>}
            </div>
          </form>
          <div className="grid gap-4 md:grid-cols-2">
            <List title={finished ? `Missing (${missing.length})` : `Not scanned yet (${missing.length})`} items={missing.map((p) => ({ code: p.product_code, reason: `${name(p)}${p.status === "in_repair" ? " · in repair" : ""}` }))} />
            <List title={`Wrong (${wrong.length})`} items={wrong} />
          </div>
          <List title={`In transit from this shop (${transit.length})`} items={transit.map((p) => ({ code: p.product_code, reason: name(p) }))} />
        </>
      )}
    </div>
  );
}

function Count({ title, n, of, cls = "" }: { title: string; n: number; of?: number; cls?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 text-center">
      <div className="text-xs font-semibold text-muted-foreground">{title}</div>
      <div className={`text-5xl font-bold ${cls}`}>{n}</div>
      {of != null && <div className="text-xs text-muted-foreground">of {of} expected</div>}
    </div>
  );
}

function List({ title, items }: { title: string; items: { code: string; reason: string }[] }) {
  return (
    <div className="rounded-xl border bg-card">
      <div className="border-b bg-muted p-2 text-sm font-semibold">{title}</div>
      <ul className="divide-y text-sm">
        {items.length === 0 && <li className="p-2 text-muted-foreground">None</li>}
        {items.map((i, k) => (
          <li key={k} className="p-2">
            <span className="font-mono">{i.code}</span> <span className="text-muted-foreground">{i.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
