import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { db } from "@/lib/catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const METHODS = [["Cash", "Cash"], ["Card", "Credit card"], ["PayPay", "PayPay"], ["Bank", "Bank transfer"]] as const;

/** Owner/manager: fix a sale that was entered the wrong way — make it an EMS parcel, or change how it was paid. */
export function FixSaleBox({ receiptId, receiptNo, payment, isEms, cod }: { receiptId: string; receiptNo: string; payment: string; isEms: boolean; cod: boolean }) {
  const qc = useQueryClient();
  const [ems, setEms] = useState("");
  const [method, setMethod] = useState(payment === "Split" ? "" : payment);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(fn: string, args: Record<string, unknown>, ok: string) {
    setBusy(true); setErr(""); setMsg("");
    const { error } = await db.rpc(fn, args);
    setBusy(false);
    if (error) return setErr(new RegExp(fn).test(error.message) ? "Ask the owner to run the sale-fix database update." : error.message);
    setMsg(ok);
    await Promise.all(["sales-list", "shipments", "register", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  }

  return (
    <div className="no-print mx-auto max-w-md space-y-3 rounded-xl border-2 border-amber-300 bg-amber-50/40 p-3">
      <p className="text-sm font-semibold">Fix this sale ({receiptNo})</p>
      <p className="text-xs text-muted-foreground">For a sale entered the wrong way. Every change is saved in the activity log with the old values.</p>
      {!cod && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{isEms ? "EMS number" : "This was an EMS parcel"}</p>
          <div className="flex gap-2">
            <Input className="flex-1 font-mono uppercase" placeholder="EA123456789JP (can be added later)" value={ems} maxLength={40} onChange={(e) => setEms(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))} />
            <Button size="sm" disabled={busy} onClick={() => void run("set_receipt_ems", { _receipt_id: receiptId, _tracking: ems, _reason: reason }, isEms ? "EMS number saved" : "Now an EMS sale — it shows on Shipments")}>{isEms ? "Save" : "Make EMS"}</Button>
          </div>
        </div>
      )}
      {!cod && (
        <div className="space-y-1">
          <p className="text-sm font-medium">Paid with <span className="font-normal text-muted-foreground">(now: {payment || "—"})</span></p>
          <div className="flex flex-wrap gap-2">
            {METHODS.map(([v, label]) => (
              <Button key={v} size="sm" variant={method === v ? "default" : "outline"} onClick={() => setMethod(v)}>{label}</Button>
            ))}
            <Button size="sm" disabled={busy || !method || method === payment} onClick={() => void run("set_receipt_payment", { _receipt_id: receiptId, _method: method, _reason: reason }, `Payment changed to ${method}`)}>Save payment</Button>
          </div>
          <p className="text-xs text-muted-foreground">Changes the cash count of that day (a sale not paid in cash should not be Cash).</p>
        </div>
      )}
      <Input placeholder="Reason (optional), e.g. EMS parcel paid by bank" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      {msg && <p role="status" className="text-sm font-semibold text-emerald-700">✓ {msg}</p>}
      {err && <p role="alert" className="text-sm font-semibold text-destructive">{err}</p>}
      {cod && <p className="text-xs text-muted-foreground">COD sale: payment and sale type can't be changed here. Use + Add tracking for the number.</p>}
    </div>
  );
}
