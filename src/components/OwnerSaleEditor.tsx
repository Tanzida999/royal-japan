import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { db } from "@/lib/catalog";
import { yen } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type EditItem = { id: string; type: "phone" | "line"; name: string; price: number };

/** Owner only: change customer, staff and item prices of a sale, remove an item, or delete the whole sale. Everything is logged. */
export function OwnerSaleEditor({ receiptId, receiptNo, items, customer, phone, staffCode, onDeleted, startOpen = false }: {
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
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const total = items.reduce((a, i) => a + (Number(prices[i.id]) || 0), 0);
  const oldTotal = items.reduce((a, i) => a + i.price, 0);

  async function refresh() {
    await Promise.all(["sales-list", "shipments", "stock", "dashboard", "register"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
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
    const r = await call("owner_edit_sale", { _receipt_id: receiptId, _customer_name: name, _customer_phone: tel, _staff_code: code, _prices: changed, _reason: reason });
    if (r) setMsg(`Saved. New total ${yen(r.total ?? total)}`);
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
        ))}
        <p className="text-right text-sm">Total {total !== oldTotal ? <><s className="text-muted-foreground">{yen(oldTotal)}</s> → </> : null}<b>{yen(total)}</b></p>
        <p className="text-xs text-muted-foreground">With one payment method the paid amount follows the new total. For a split payment the last payment changes. Check the payment with "Fix this sale" after.</p>
      </div>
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
