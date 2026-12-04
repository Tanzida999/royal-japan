import { createFileRoute, Link } from "@tanstack/react-router";
import { useCurrentShop } from "@/lib/shop-context";
import { ShopScope } from "@/components/ShopScope";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { jstDate, meQuery, shopsQuery, yen } from "@/lib/app";
import { db } from "@/lib/catalog";
import { pageMeta } from "@/lib/metadata";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/returns")({
  head: () => pageMeta("Returns report — Mobile Shop Manager", "Monthly returns, exchanges and refunds, and where every returned phone is now."),
  component: ReturnsReport,
});

type Row = {
  return_id: string; returned_at: string; kind: "exchange" | "refund"; reason: string; refund_amount: number; refund_method: string | null;
  shop: string | null; taken_by: string; receipt_no: string; sold_at: string; sale_price: number; sold_by: string;
  product_id: string | null; product_code: string | null; imei: string | null; phone: string;
  now_status: string | null; now_shop: string | null; repaired_at: string | null; repair_note: string | null;
  resold_receipt: string | null; resold_at: string | null; resold_price: number | null; tracked: boolean;
};

const thisMonth = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
const lastDay = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y!, mo!, 0)).toISOString().slice(0, 10); };

function where(r: Row) {
  if (!r.product_id) return { text: "Phone missing from the system", cls: "text-destructive" };
  if (r.resold_receipt) return { text: `Sold again ${r.resold_receipt} · ${yen(r.resold_price ?? 0)}`, cls: "text-emerald-700" };
  if (r.now_status === "in_repair") return { text: `In repair · ${r.now_shop ?? ""}`, cls: "text-amber-700" };
  if (r.now_status === "in_stock") return { text: `Repaired, in stock · ${r.now_shop ?? ""}`, cls: "text-emerald-700" };
  if (r.now_status === "in_transit") return { text: "In transit to another shop", cls: "" };
  return { text: r.now_status ?? "—", cls: "text-destructive" };
}

function ReturnsReport() {
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const priv = me?.role === "owner" || Boolean(me?.manager);
  const [month, setMonth] = useState(thisMonth());
  const [mgrShop, setMgrShop] = useState("");
  const top = useCurrentShop();
  const isOwner = me?.role === "owner";
  // owner: follows the shop picker at the top; manager: own dropdown here (no picker at the top)
  const shop = isOwner ? (top.shopId ? shops.find((x) => x.id === top.shopId)?.name ?? "" : "") : mgrShop;
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["returns-report", month],
    queryFn: async () => {
      const { data, error } = await db.rpc("returns_report", { _from: `${month}-01`, _to: lastDay(month) });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
  });
  const shown = useMemo(() => rows.filter((r) => !shop || r.shop === shop), [rows, shop]);
  const s = useMemo(() => {
    const by = (f: (r: Row) => boolean) => shown.filter(f);
    const money: Record<string, number> = {};
    shown.forEach((r) => { if (r.refund_amount > 0) money[r.refund_method ?? "—"] = (money[r.refund_method ?? "—"] ?? 0) + r.refund_amount; });
    return {
      total: shown.length,
      exchanges: by((r) => r.kind === "exchange").length,
      refunds: by((r) => r.kind === "refund").length,
      salesValue: shown.reduce((a, r) => a + r.sale_price, 0),
      paidBack: shown.reduce((a, r) => a + r.refund_amount, 0),
      money,
      inRepair: by((r) => !r.resold_receipt && r.now_status === "in_repair").length,
      inStock: by((r) => !r.resold_receipt && r.now_status === "in_stock").length,
      resold: by((r) => Boolean(r.resold_receipt)).length,
      untracked: by((r) => !r.tracked),
    };
  }, [shown]);

  function csv() {
    const head = ["Returned", "Type", "Reason", "Money back", "Method", "Shop", "Taken back by", "Receipt", "Sold", "Sale price", "Sold by", "Product code", "IMEI", "Phone", "Now", "Repaired", "Repair note", "Sold again", "Resale price", "Tracked"];
    const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const text = [head, ...shown.map((r) => [jstDate(r.returned_at), r.kind, r.reason, r.refund_amount, r.refund_method, r.shop, r.taken_by, r.receipt_no, jstDate(r.sold_at), r.sale_price, r.sold_by, r.product_code, r.imei, r.phone, where(r).text, r.repaired_at ? jstDate(r.repaired_at) : "", r.repair_note, r.resold_receipt, r.resold_price, r.tracked ? "yes" : "NO"])].map((l) => l.map(q).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
    a.download = `returns-${month}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  return (
    <div className="space-y-4">
      <div className="page-toolbar">
        <h1 className="mr-auto text-2xl font-bold">Returns &amp; exchanges</h1>
        <input type="month" className="field" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" />
        {priv && !isOwner && (
          <select className="field" value={mgrShop} onChange={(e) => setMgrShop(e.target.value)} aria-label="Shop">
            <option value="">All shops</option>
            {shops.map((x) => <option key={x.id} value={x.name}>{x.name}</option>)}
          </select>
        )}
        <Button variant="outline" disabled={!shown.length} onClick={csv}><Download /> CSV</Button>
      </div>
      {isOwner && <ShopScope />}
      {error && <p role="alert" className="text-destructive">{/returns_report/.test((error as Error).message) ? "Ask the owner to run the returns report database update." : (error as Error).message}</p>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card title="Returned phones" value={String(s.total)} sub={`${s.exchanges} exchange · ${s.refunds} refund`} />
        <Card title="Value of returned sales" value={yen(s.salesValue)} sub="taken out of sales & profit" />
        <Card title="Money given back" value={yen(s.paidBack)} sub={Object.entries(s.money).map(([k, v]) => `${k} ${yen(v)}`).join(" · ") || "—"} />
        <Card title="Tracking" value={s.untracked.length ? `${s.untracked.length} problem${s.untracked.length > 1 ? "s" : ""}` : "All tracked ✓"} cls={s.untracked.length ? "text-destructive" : "text-emerald-700"} sub="every returned phone is in the system" />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Card title="Still in repair" value={String(s.inRepair)} cls={s.inRepair ? "text-amber-700" : ""} />
        <Card title="Repaired, back in stock" value={String(s.inStock)} />
        <Card title="Sold again" value={String(s.resold)} />
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr><th className="p-2">Returned</th><th className="p-2">Phone</th><th className="p-2">Reason</th><th className="p-2">Type</th><th className="p-2 text-right">Money back</th><th className="p-2">Original sale</th><th className="p-2">Where it is now</th><th className="p-2">Tracked</th></tr>
          </thead>
          <tbody>
            {isLoading && <tr><td className="p-3 text-muted-foreground" colSpan={8}>Loading…</td></tr>}
            {!isLoading && !shown.length && <tr><td className="p-3 text-muted-foreground" colSpan={8}>No returns in this month.</td></tr>}
            {shown.map((r) => {
              const w = where(r);
              return (
                <tr key={r.return_id} className="border-t align-top">
                  <td className="p-2 whitespace-nowrap">{jstDate(r.returned_at)}<div className="text-xs text-muted-foreground">{r.shop} · {r.taken_by}</div></td>
                  <td className="p-2">{r.product_id ? <Link to="/product/$id" params={{ id: r.product_id }} className="text-primary underline-offset-2 hover:underline">{r.phone}</Link> : r.phone}<div className="font-mono text-xs text-muted-foreground">{r.product_code} · {r.imei}</div></td>
                  <td className="p-2">{r.reason}</td>
                  <td className="p-2 capitalize">{r.kind}</td>
                  <td className="p-2 text-right whitespace-nowrap">{yen(r.refund_amount)}<div className="text-xs text-muted-foreground">{r.refund_method ?? ""}</div></td>
                  <td className="p-2 whitespace-nowrap">{r.receipt_no} · {jstDate(r.sold_at)}<div className="text-xs text-muted-foreground">{yen(r.sale_price)} · {r.sold_by}</div></td>
                  <td className={`p-2 font-medium ${w.cls}`}>{w.text}{r.repaired_at && <div className="text-xs font-normal text-muted-foreground">Repaired {jstDate(r.repaired_at)}{r.repair_note ? ` · ${r.repair_note}` : ""}</div>}</td>
                  <td className="p-2">{r.tracked ? <span className="text-emerald-700">✓</span> : <span className="font-semibold text-destructive">Check</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Card({ title, value, sub, cls = "" }: { title: string; value: string; sub?: string; cls?: string }) {
  return (
    <div className="rounded-xl border bg-card p-3">
      <div className="text-xs font-semibold text-muted-foreground">{title}</div>
      <div className={`text-2xl font-bold ${cls}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}
