import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { db } from "@/lib/catalog";
import { yen } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type EditItem = { id: string; type: "phone" | "line"; name: string; price: number; productId?: string | null; cost?: number | null };

/** Owner only: change customer, staff and item prices of a sale, remove an item, or delete the whole sale. Everything is logged. */
// chip value → stored method (+ card machine for credit cards)
const PAY_CHOICES = [["Cash", "Cash"], ["Card:SMBC", "Credit card · SMBC"], ["Card:KPay", "Credit card · KPay"], ["PayPay", "PayPay"], ["Bank", "Bank transfer"]] as const;
type PayRow = { method: string; other: string; amount: string };
const toRow = (p: { method: string; amount: number; card?: string }): PayRow => {
  const v = p.method === "Card" ? `Card:${p.card ?? ""}` : p.method;
  if (PAY_CHOICES.some(([c]) => c === v)) return { method: v, other: "", amount: String(p.amount) };
  if (p.method === "Card") return { method: "Card:", other: "", amount: String(p.amount) }; // old card sale without machine → staff must pick
  return { method: "Other", other: p.method, amount: String(p.amount) };
};

export function OwnerSaleEditor({ receiptId, receiptNo, items, customer, phone, staffCode, onDeleted, startOpen = false, payments = [], receiptTotal, cod = false }: {
  payments?: { method: string; amount: number }[]; receiptTotal?: number; cod?: boolean;
  startOpen?: boolean; receiptId: string; receiptNo: string; items: EditItem[]; customer: string; phone: string; staffCode: string; onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  // opened from the ✎ Edit button in the list: jump straight to the editor
  useEffect(() => { if (startOpen) setTimeout(() => document.getElementById("owner-sale-editor")?.scrollIntoView({ behavior: "smooth", block: "start" }), 150); }, [startOpen]);
  const [name, setName] = useState(customer);
  const [tel, setTel] = useState(phone);
  const [code, setCode] = useState(staffCode);
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.id, String(i.price)])));
  // purchase price (cost) of each sold phone: owner can add or correct it here
  const [costs, setCosts] = useState<Record<string, string>>(() => Object.fromEntries(items.filter((i) => i.productId).map((i) => [i.id, i.cost ? String(i.cost) : ""])));
  const [savedCosts, setSavedCosts] = useState(costs);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const total = items.reduce((a, i) => a + (Number(prices[i.id]) || 0), 0);
  // payments: any number of methods (split), incl. an "Other" method name; must add up to the sale total
  const [savedTotal, setSavedTotal] = useState(receiptTotal ?? items.reduce((a, i) => a + i.price, 0));
  const [pays, setPays] = useState<PayRow[]>(() => {
    if (!payments.length) return [{ method: "Cash", other: "", amount: String(receiptTotal ?? 0) }];
    const rows = payments.map(toRow);
    // cash handed over includes the change given back: show only what was kept
    let extra = rows.reduce((a, p) => a + (Number(p.amount) || 0), 0) - (receiptTotal ?? 0);
    for (const r of rows) if (extra > 0 && r.method === "Cash") { const c = Math.min(extra, Number(r.amount) || 0); r.amount = String((Number(r.amount) || 0) - c); extra -= c; }
    return rows;
  });
  const paySum = pays.reduce((a, p) => a + (Number(p.amount) || 0), 0);
  const payLeft = savedTotal - paySum;
  const setPay = (i: number, patch: Partial<PayRow>) => setPays(pays.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  async function savePayments() {
    if (pays.some((p) => p.method === "Other" && !p.other.trim())) return setErr("Write the name of the other payment method");
    if (pays.some((p) => p.method === "Card:")) return setErr("Credit card: pick SMBC or KPay");
    if (payLeft !== 0) return setErr(payLeft > 0 ? `¥${payLeft.toLocaleString("ja-JP")} is still missing` : `¥${(-payLeft).toLocaleString("ja-JP")} too much`);
    const r = await call("owner_set_payments", { _receipt_id: receiptId, _payments: pays.map((p) => p.method.startsWith("Card:") ? { method: "Card", card: p.method.slice(5), amount: Number(p.amount) || 0 } : { method: p.method === "Other" ? p.other.trim() : p.method, amount: Number(p.amount) || 0 }), _reason: reason });
    if (r) setMsg("Payments saved");
  }
  const oldTotal = items.reduce((a, i) => a + i.price, 0);

  async function refresh() {
    await Promise.all(["sales-list", "shipments", "stock", "stock-costs", "dashboard", "register"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  }
  async function call(fn: string, args: Record<string, unknown>) {
    setBusy(true); setErr(""); setMsg("");
    const { data, error } = await db.rpc(fn, args);
    setBusy(false);
    if (error) { setErr(new RegExp(fn).test(error.message) ? "Ask the owner to run the sales edit database update." : error.message); return null; }
    await refresh();
    return data as { deleted?: boolean; total?: number; phones_back_in_stock?: number };
  }
  async function save() {
    const changed = items.filter((i) => String(i.price) !== prices[i.id]).map((i) => ({ id: i.id, type: i.type, price: Number(prices[i.id]) }));
    if (changed.some((c) => !Number.isFinite(c.price) || c.price < 0)) return setErr("Prices must be numbers (0 or more)");
    const costChanged = items.filter((i) => i.productId && costs[i.id] !== savedCosts[i.id] && costs[i.id] !== "");
    if (costChanged.some((i) => Number(costs[i.id]) <= 0)) return setErr("Purchase price must be more than ¥0");
    for (const i of costChanged) {
      if (!(await call("set_product_cost", { _product_id: i.productId, _purchase_price: Number(costs[i.id]) }))) return;
    }
    if (costChanged.length) setSavedCosts({ ...savedCosts, ...Object.fromEntries(costChanged.map((i) => [i.id, costs[i.id]])) });
    const otherChanges = changed.length || name !== customer || tel !== phone || code !== staffCode;
    if (!otherChanges) { if (costChanged.length) setMsg(`Purchase price saved (${costChanged.length} phone${costChanged.length === 1 ? "" : "s"})`); return; }
    const r = await call("owner_edit_sale", { _receipt_id: receiptId, _customer_name: name, _customer_phone: tel, _staff_code: code, _prices: changed, _reason: reason });
    if (r) {
      setMsg(`Saved. New total ${yen(r.total ?? total)}`);
      const nt = r.total ?? total;
      // one payment follows the new total by itself
      if (nt !== savedTotal && pays.length === 1) setPays([{ ...pays[0], amount: String(nt) }]);
      setSavedTotal(nt);
    }
  }
  async function removeItem(i: EditItem) {
    if (!window.confirm(`Remove "${i.name}" (${yen(i.price)}) from ${receiptNo}?\n\n${i.type === "phone" ? "The phone goes back to stock." : "It is taken off the receipt."} The total changes. A copy is kept in the activity log.`)) return;
    const r = await call("owner_delete_sale_item", { _receipt_id: receiptId, _item_id: i.id, _type: i.type, _reason: reason });
    if (r?.deleted) onDeleted(); else if (r) setMsg(`Removed ${i.name}. New total ${yen(r.total ?? 0)}`);
  }
  async function removeAll() {
    if (reason.trim().length < 3) return setErr("Write why this sale is deleted (reason box)");
    if (!window.confirm(`Delete the whole sale ${receiptNo} (${yen(oldTotal)})?\n\nThis cannot be undone. Phones go back to stock and it leaves the sales totals. A full copy is kept in the activity log.`)) return;
    const r = await call("owner_delete_sale", { _receipt_id: receiptId, _reason: reason });
    if (r) onDeleted();
  }

  if (!open) return (
    <div className="no-print mx-auto max-w-md">
      <Button variant="outline" className="w-full border-red-300 text-red-700 hover:bg-red-50" onClick={() => setOpen(true)}>✎ Edit or delete this sale (owner)</Button>
    </div>
  );
  return (
    <div id="owner-sale-editor" className="no-print mx-auto max-w-md scroll-mt-20 space-y-3 rounded-xl border-2 border-red-300 bg-red-50/30 p-3">
      <div className="flex items-center justify-between"><p className="font-semibold">Edit {receiptNo}</p><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button></div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm">Customer<Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
        <label className="space-y-1 text-sm">Customer phone<Input value={tel} maxLength={50} onChange={(e) => setTel(e.target.value)} /></label>
        <label className="space-y-1 text-sm">Staff code (who sold)<Input className="font-mono uppercase" value={code} maxLength={20} onChange={(e) => setCode(e.target.value.toUpperCase())} /></label>
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">Items</p>
        {items.map((i) => (
          <div key={i.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate" title={i.name}>{i.name}</span>
            <Input aria-label={`Price of ${i.name}`} inputMode="numeric" className="h-9 w-28 text-right" value={prices[i.id]} onChange={(e) => setPrices({ ...prices, [i.id]: e.target.value.replace(/\D/g, "") })} />
            <Button size="sm" variant="ghost" className="text-red-700" disabled={busy} title="Remove this item" onClick={() => void removeItem(i)}>✕</Button>
          </div>
        )).flatMap((row, k) => {
          const i = items[k];
          if (!i.productId) return [row];
          const c = Number(costs[i.id]) || 0, p = Number(prices[i.id]) || 0;
          return [row, (
            <div key={`c-${i.id}`} className="-mt-0.5 flex items-center gap-2 pl-3 text-xs">
              <span className={`min-w-0 flex-1 ${c ? "text-muted-foreground" : "font-semibold text-amber-700"}`}>↳ Purchase price (cost){c ? ` · profit ${yen(p - c)}` : " — not entered"}</span>
              <Input aria-label={`Purchase price of ${i.name}`} inputMode="numeric" placeholder="¥ cost" className="h-8 w-28 text-right text-xs" value={costs[i.id] ?? ""} onChange={(e) => setCosts({ ...costs, [i.id]: e.target.value.replace(/\D/g, "") })} />
              <span className="w-9" />
            </div>
          )];
        })}
        <p className="text-right text-sm">Total {total !== oldTotal ? <><s className="text-muted-foreground">{yen(oldTotal)}</s> → </> : null}<b>{yen(total)}</b></p>
        <p className="text-xs text-muted-foreground">Save the prices first; with one payment method the payment follows the new total, a split payment you fix below.</p>
      </div>
      {!cod ? (
        <div className="space-y-1.5 rounded-lg border bg-background p-2.5">
          <p className="text-sm font-medium">How the customer paid <span className="font-normal text-muted-foreground">(sale total {yen(savedTotal)})</span></p>
          {pays.map((p, i) => (
            <div key={i} className="space-y-1">
              {p.method === "Card:" && <p className="text-xs font-semibold text-amber-700">Credit card — pick SMBC or KPay</p>}
              <div className="flex flex-wrap items-center gap-1">
                {PAY_CHOICES.map(([v, l]) => <Button key={v} type="button" size="sm" variant={p.method === v ? "default" : "outline"} onClick={() => setPay(i, { method: v })}>{l}</Button>)}
                <Button type="button" size="sm" variant={p.method === "Other" ? "default" : "outline"} onClick={() => setPay(i, { method: "Other" })}>Other…</Button>
              </div>
              <div className="flex items-center gap-2">
                {p.method === "Other" && <Input className="h-9 flex-1" placeholder="Method name, e.g. d払い, Rakuten Pay, gift card" maxLength={30} value={p.other} onChange={(e) => setPay(i, { other: e.target.value })} />}
                <Input aria-label="Amount" inputMode="numeric" className={`h-9 text-right ${p.method === "Other" ? "w-28" : "w-36"}`} value={p.amount} onChange={(e) => setPay(i, { amount: e.target.value.replace(/\D/g, "") })} />
                {pays.length > 1 && <Button type="button" size="sm" variant="ghost" className="text-red-700" onClick={() => setPays(pays.filter((_, j) => j !== i))}>✕</Button>}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button type="button" size="sm" variant="outline" onClick={() => setPays([...pays, { method: "PayPay", other: "", amount: payLeft > 0 ? String(payLeft) : "" }])}>+ Add another payment</Button>
            <span className={`ml-auto text-sm font-semibold ${payLeft === 0 ? "text-emerald-700" : "text-amber-700"}`}>{payLeft === 0 ? "✓ Matches the total" : payLeft > 0 ? `¥${payLeft.toLocaleString("ja-JP")} missing` : `¥${(-payLeft).toLocaleString("ja-JP")} too much`}</span>
          </div>
          <Button size="sm" disabled={busy || payLeft !== 0} onClick={() => void savePayments()}>Save payments</Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">COD sale: paid on delivery, the payment can't be changed.</p>}
      <Input placeholder="Reason (needed to delete), e.g. entered twice" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      {msg && <p role="status" className="text-sm font-semibold text-emerald-700">✓ {msg}</p>}
      {err && <p role="alert" className="text-sm font-semibold text-destructive">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save changes"}</Button>
        <Button variant="outline" className="ml-auto border-red-400 text-red-700 hover:bg-red-50" disabled={busy} onClick={() => void removeAll()}>🗑 Delete whole sale</Button>
      </div>
      <p className="text-xs text-muted-foreground">Sales with a return / exchange can't be edited here. Every change keeps a copy of the old sale in Activity.</p>
    </div>
  );
}
