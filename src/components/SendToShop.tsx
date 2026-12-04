import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft } from "lucide-react";
import { db } from "@/lib/catalog";
import { shopsQuery } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/** Send a phone from this shop to another shop (with a note). It is then "on the way" until the other shop receives it on Transfers. */
export function SendToShop({ productId, code, fromShopId, size = "sm", label = "Send" }: { productId: string; code: string; fromShopId: string; size?: "sm" | "default"; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant="outline" onClick={() => setOpen(true)}><ArrowRightLeft />{label}</Button>
      {open && <SendDialog productId={productId} code={code} fromShopId={fromShopId} onClose={() => setOpen(false)} />}
    </>
  );
}

function SendDialog({ productId, code, fromShopId, onClose }: { productId: string; code: string; fromShopId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: shops = [] } = useQuery(shopsQuery);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const others = shops.filter((s) => s.id !== fromShopId);

  async function send() {
    setBusy(true); setErr("");
    const { error } = await db.rpc("send_transfer", { _product_id: productId, _to_shop_id: to, _note: note });
    setBusy(false);
    if (error) return setErr(/send_transfer/.test(error.message) ? "Ask the owner to run the transfer database update." : error.message);
    setDone(`${code} is on the way to ${shops.find((s) => s.id === to)?.name ?? "the shop"}. They press Receive on Transfers when it arrives.`);
    await Promise.all(["stock", "transfers", "find-products", "stock-today", "phone-timeline"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle className="flex items-center gap-2"><ArrowRightLeft className="size-5 text-primary" />Send {code} to another shop</DialogTitle>
        {done ? (
          <div className="space-y-3">
            <p className="rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-800">✓ {done}</p>
            <Button onClick={onClose}>Done</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm font-semibold">Send to</p>
            <div className="flex flex-wrap gap-2">
              {others.map((s) => <Button key={s.id} type="button" variant={to === s.id ? "default" : "outline"} onClick={() => setTo(s.id)}>{s.name}</Button>)}
            </div>
            <label className="block space-y-1 text-sm">Note (why / for whom, optional)
              <Input value={note} maxLength={300} placeholder="e.g. customer will buy it there tomorrow" onChange={(e) => setNote(e.target.value)} />
            </label>
            {err && <p role="alert" className="text-sm font-semibold text-destructive">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button disabled={busy || !to} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
