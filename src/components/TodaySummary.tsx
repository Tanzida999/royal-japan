import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/catalog";
import { jstDate, yen } from "@/lib/app";

/** Start of today in Japan time, as an ISO string (for created_at >= filters). */
function jstDayStart() {
  return new Date(`${jstDate(new Date())}T00:00:00+09:00`).toISOString();
}

function PickRow({ children, onClick, on, className = "" }: { children: React.ReactNode; onClick?: () => void; on?: boolean; className?: string }) {
  if (!onClick) return <div className={`flex justify-between text-sm ${className}`}>{children}</div>;
  return (
    <button type="button" onClick={onClick} className={`-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between gap-2 rounded-md px-1.5 py-0.5 text-left text-sm hover:bg-primary/10 ${on ? "bg-primary/15 ring-1 ring-primary" : ""} ${className}`}>
      {children}<span aria-hidden className="text-xs text-primary">›</span>
    </button>
  );
}

function Tile({ label, value, sub, tone, onClick }: { label: string; value: string | number; sub?: string; tone?: "good" | "warn"; onClick?: () => void }) {
  if (onClick) return (
    <button type="button" onClick={onClick} className="rounded-lg border bg-background p-3 text-left hover:border-primary hover:bg-primary/5">
      <div className="text-xs text-muted-foreground">{label} <span className="text-primary">›</span></div>
      <div className={`text-xl font-bold leading-tight ${tone === "good" ? "text-emerald-700" : tone === "warn" ? "text-amber-700" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </button>
  );
  return (
    <div className="rounded-lg border bg-background p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-xl font-bold leading-tight ${tone === "good" ? "text-emerald-700" : tone === "warn" ? "text-amber-700" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function Box({ title, children, date }: { title: string; children: React.ReactNode; date?: string }) {
  return (
    <section className="space-y-2 rounded-xl border-2 border-primary/20 bg-card p-3 sm:p-4" aria-label={title}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">{date ?? new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Tokyo", weekday: "short", day: "numeric", month: "short" })}</span>
      </div>
      {children}
    </section>
  );
}

type SaleLike = {
  receipt_id: string | null;
  receipt_no: string;
  product_id: string;
  sale_price: number;
  payment: string;
  shop_id: string;
  created_at: string;
  returned_at?: string | null;
  products?: { storage?: string } | null;
};

const fmtDay = (d: string) => new Date(`${d}T12:00:00+09:00`).toLocaleDateString("en-GB", { timeZone: "Asia/Tokyo", day: "numeric", month: "short", year: "numeric" });

/** Sales summary for a JST date range (default: today). Follows the page's shop choice; returns are not counted. */
export type ReceiptMoney = { id: string; shop_id: string; created_at: string; total: number; change_due: number | null; payment: string | null; payment_breakdown: { method: string; amount: number; card?: string }[] | null; cod: boolean | null };
type Ship = { carrier: string | null; status: string; platform?: string | null } | undefined;
const METHOD_LABEL: Record<string, string> = { Cash: "Cash", Card: "Credit card", PayPay: "PayPay", Bank: "Bank transfer", COD: "COD" };

/** Which "What was sold" group a sale line belongs to (same rules as the summary). */
export function saleKind(r: SaleLike, sh: Ship) {
  const name = `${r.products?.models?.brand ?? ""} ${r.products?.models?.model ?? ""}`.trim();
  if (sh && (sh.carrier === "EMS" || /EMS/.test(sh.platform ?? ""))) return "EMS";
  if (r.product_id) return "Phones";
  if (r.products?.product_code === "Accessory" || /film|フィルム|case|ケース|cover|charger|cable|ケーブル|adapter|earphone|airpods|glass pro/i.test(name)) return "Accessories";
  if (/shipping fee|cod/i.test(name)) return "COD fee";
  if (/repair|service|修理|screen|battery|fix|画面|交換|backglass|back glass/i.test(name)) return "Repair / service";
  return "Other items";
}
/** Money of one receipt per "Money received" label (Cash, Card, …, COD (delivered) / COD not delivered yet). */
export function receiptMoney(rc: ReceiptMoney, sh: Ship) {
  const out: Record<string, number> = {};
  const parts = Array.isArray(rc.payment_breakdown) && rc.payment_breakdown.length ? rc.payment_breakdown : [{ method: rc.payment ?? "Other", amount: rc.total }];
  let change = rc.change_due ?? 0;
  for (const pt of parts) {
    let amt = Number(pt.amount) || 0;
    if (pt.method === "Cash" && change > 0) { const c = Math.min(change, amt); amt -= c; change -= c; }
    const card = (pt as { card?: string }).card;
    const k = pt.method === "COD" || rc.cod ? (sh?.status === "delivered" ? "COD (delivered)" : "COD not delivered yet")
      : pt.method === "Card" && card ? `Credit card · ${card}` : METHOD_LABEL[pt.method] ?? pt.method;
    out[k] = (out[k] ?? 0) + amt;
  }
  return out;
}
export type SummaryPick = { kind?: string; money?: string; from: string; to: string };

export function SalesToday({ rows, shopId, online, costs, isOwner, from, to, receiptsMoney = [], shipOf, onPick, picked }: {
  onPick?: (p: SummaryPick) => void;
  picked?: { kind?: string; money?: string } | null;
  receiptsMoney?: ReceiptMoney[];
  shipOf?: (receiptId: string | null) => Ship;
  rows: SaleLike[];
  shopId: string;
  online: (receiptId: string | null) => boolean;
  costs: Record<string, number>;
  isOwner: boolean;
  from?: string;
  to?: string;
}) {
  const today = jstDate(new Date());
  const a = from || (to ? "0000-01-01" : today);
  const b = to || (from ? today : today);
  const isToday = a === today && b === today;
  const inRange = (iso: string) => { const d = jstDate(iso); return d >= a && d <= b; };
  const title = isToday ? "Today's sales" : "Sales summary";
  const dateLabel = isToday ? undefined : a === b ? fmtDay(a) : `${a === "0000-01-01" ? "Start" : fmtDay(a)} – ${fmtDay(b)}`;
  const mine = rows.filter((r) => !shopId || r.shop_id === shopId);
  const sold = mine.filter((r) => inRange(r.created_at) && !r.returned_at);
  const returned = mine.filter((r) => r.returned_at && inRange(r.returned_at));
  const days = new Set(sold.map((r) => jstDate(r.created_at))).size;
  const amount = sold.reduce((a, r) => a + r.sale_price, 0);
  const receipts = new Set(sold.map((r) => r.receipt_id ?? r.receipt_no)).size;
  const phones = sold.filter((r) => r.product_id);
  const others = sold.filter((r) => !r.product_id).reduce((a, r) => a + (Number(/× (\d+)/.exec(r.products?.storage ?? "")?.[1]) || 1), 0);
  const onlineAmt = sold.filter((r) => online(r.receipt_id)).reduce((a, r) => a + r.sale_price, 0);
  const byPay: Record<string, number> = {};
  for (const r of sold) byPay[r.payment || "Other"] = (byPay[r.payment || "Other"] ?? 0) + r.sale_price;
  // what was sold: phones / accessories / repair / EMS / COD fee / other (EMS = whole receipt sent by EMS)
  const kinds: Record<string, { amt: number; n: number }> = {};
  const addK = (k: string, amt: number) => { const c = (kinds[k] ??= { amt: 0, n: 0 }); c.amt += amt; c.n += 1; };
  // EMS and repair are always listed (also when 0) so they can be opened from here
  kinds["EMS"] = { amt: 0, n: 0 }; kinds["Repair / service"] = { amt: 0, n: 0 };
  for (const r of sold) addK(saleKind(r, shipOf?.(r.receipt_id)), r.sale_price);
  // money received, from each receipt's payments (split payments counted per method, change given back taken off cash)
  const soldReceipts = new Set(sold.map((r) => r.receipt_id).filter(Boolean));
  const money: Record<string, number> = {};
  let codOpen = 0;
  for (const rc of receiptsMoney) {
    if (!soldReceipts.has(rc.id)) continue;
    for (const [k, v] of Object.entries(receiptMoney(rc, shipOf?.(rc.id)))) {
      if (k === "COD not delivered yet") codOpen += v; else money[k] = (money[k] ?? 0) + v;
    }
  }
  const received = Object.values(money).reduce((a, v) => a + v, 0);
  // phones without a cost (¥0 / missing) would show the whole price as profit, so they are left out and counted
  const withCost = phones.filter((r) => (costs[r.product_id] ?? 0) > 0);
  const noCost = phones.length - withCost.length;
  const profit = withCost.reduce((a, r) => a + r.sale_price - costs[r.product_id]!, 0);

  return (
    <Box title={title} date={dateLabel}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Sales total" value={yen(amount)} sub={`${receipts} receipt${receipts === 1 ? "" : "s"}`} tone={amount ? "good" : undefined} />
        <Tile onClick={onPick && (() => onPick({ kind: "Phones", from: a, to: b }))} label="Phones sold" value={phones.length} sub={others ? `+ ${others} other item${others === 1 ? "" : "s"}` : "no other items"} />
        <Tile label="In store / online" value={yen(amount - onlineAmt)} sub={`online ${yen(onlineAmt)}`} />
        {isOwner
          ? <Tile label="Phone profit" value={yen(profit)} sub={noCost ? `${noCost} phone${noCost === 1 ? "" : "s"} without cost left out` : "sale price − cost"} tone={profit < 0 || noCost ? "warn" : undefined} />
          : <Tile label={isToday ? "Returns today" : "Returns"} value={returned.length} sub={returned.length ? `${yen(returned.reduce((a, r) => a + r.sale_price, 0))} not counted` : "none"} tone={returned.length ? "warn" : undefined} />}
      </div>
      {sold.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg border bg-background p-2.5">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What was sold</p>
            {Object.entries(kinds).sort((x, y) => y[1].amt - x[1].amt || (x[0] === "EMS" ? -1 : 1)).map(([k, v]) => (
              <PickRow key={k} on={picked?.kind === k} onClick={onPick && (() => onPick({ kind: k, from: a, to: b }))}><span>{k} <span className="text-muted-foreground">×{v.n}</span></span><b>{yen(v.amt)}</b></PickRow>
            ))}
          </div>
          {receiptsMoney.length > 0 && (
            <div className="rounded-lg border bg-background p-2.5">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Money received</p>
              {Object.entries(money).sort((x, y) => y[1] - x[1]).map(([k, v]) => (
                <PickRow key={k} on={picked?.money === k} onClick={onPick && (() => onPick({ money: k, from: a, to: b }))}><span>{k}</span><b>{yen(v)}</b></PickRow>
              ))}
              <div className="mt-1 flex justify-between border-t pt-1 text-sm font-semibold"><span>Received</span><span className="text-emerald-700">{yen(received)}</span></div>
              {codOpen > 0 && <PickRow on={picked?.money === "COD not delivered yet"} className="text-amber-800" onClick={onPick && (() => onPick({ money: "COD not delivered yet", from: a, to: b }))}><span>COD not delivered yet</span><b>{yen(codOpen)}</b></PickRow>}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {receiptsMoney.length > 0 ? (sold.length === 0 && <span className="text-muted-foreground">{isToday ? "No sales yet today." : "No sales in these dates."}</span>) : Object.keys(byPay).length === 0
          ? <span className="text-muted-foreground">{isToday ? "No sales yet today." : "No sales in these dates."}</span>
          : Object.entries(byPay).sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k}><span className="text-muted-foreground">{k}</span> <b>{yen(v)}</b></span>)}
        {!isToday && days > 0 && <span><span className="text-muted-foreground">Days with sales</span> <b>{days}</b> · <span className="text-muted-foreground">per day</span> <b>{yen(Math.round(sold.reduce((x, r) => x + r.sale_price, 0) / days))}</b></span>}
        {isOwner && returned.length > 0 && <span className="font-semibold text-amber-700">Returned{isToday ? " today" : ""}: {returned.length} ({yen(returned.reduce((a, r) => a + r.sale_price, 0))}) — not counted</span>}
      </div>
    </Box>
  );
}

type StockLike = { id: string; status: string; selling_price: number; current_shop_id: string };

/** Today's stock movement + what is on hand now (Stock page). Follows the current shop. */
export function StockToday({ rows, shopId, costs, isOwner }: { rows: StockLike[]; shopId: string; costs: Record<string, number>; isOwner: boolean }) {
  const start = jstDayStart();
  const { data: t } = useQuery({
    queryKey: ["stock-today", shopId, jstDate(new Date())],
    refetchInterval: 60_000,
    queryFn: async () => {
      let added = supabase.from("products").select("id, selling_price, status").gte("created_at", start);
      if (shopId) added = added.eq("shop_id", shopId);
      let sold = supabase.from("sales").select("id, sale_price, returned_at").not("product_id", "is", null).gte("created_at", start);
      if (shopId) sold = sold.eq("shop_id", shopId);
      let back = db.from("product_returns").select("id").gte("created_at", start);
      if (shopId) back = back.eq("shop_id", shopId);
      const [a, s, r] = await Promise.all([added, sold, back]);
      return {
        added: (a.data ?? []) as { id: string; selling_price: number; status: string }[],
        sold: ((s.data ?? []) as { sale_price: number; returned_at: string | null }[]).filter((x) => !x.returned_at),
        returned: r.error ? 0 : (r.data ?? []).length,
      };
    },
  });
  const here = rows.filter((r) => !shopId || r.current_shop_id === shopId);
  const inStock = here.filter((r) => r.status === "in_stock");
  const value = inStock.reduce((a, r) => a + (r.selling_price || 0), 0);
  const cost = inStock.reduce((a, r) => a + (costs[r.id] ?? 0), 0);
  const transit = here.filter((r) => r.status === "in_transit").length;
  const repair = here.filter((r) => r.status === "in_repair").length;
  const added = t?.added ?? [];
  const sold = t?.sold ?? [];

  return (
    <Box title="Today's stock">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Added today" value={t ? added.length : "…"} sub={t ? (isOwner ? `${yen(added.reduce((a, r) => a + (r.selling_price || 0), 0))} at selling price` : "phones added") : undefined} tone={added.length ? "good" : undefined} />
        <Tile label="Sold today" value={t ? sold.length : "…"} sub={t ? `phones · ${yen(sold.reduce((a, r) => a + r.sale_price, 0))}` : undefined} />
        <Tile label="In stock now" value={inStock.length} sub={isOwner ? `${yen(value)} at selling price` : "phones in this shop"} />
        {isOwner
          ? <Tile label="Stock cost" value={yen(cost)} sub="what the stock in hand cost" />
          : <Tile label="Returned today" value={t ? t.returned : "…"} sub="phones back from customers" tone={t?.returned ? "warn" : undefined} />}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span><span className="text-muted-foreground">In transit</span> <b>{transit}</b></span>
        <span><span className="text-muted-foreground">In repair</span> <b>{repair}</b></span>
        {isOwner && <span><span className="text-muted-foreground">Returned today</span> <b>{t ? t.returned : "…"}</b></span>}
        {t && added.length > 0 && <span><span className="text-muted-foreground">Added today and already sold</span> <b>{added.filter((x) => x.status === "sold").length}</b></span>}
      </div>
    </Box>
  );
}
