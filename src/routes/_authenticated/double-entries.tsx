import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery, yen } from "@/lib/app";
import { db } from "@/lib/catalog";
import { pageMeta } from "@/lib/metadata";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProductPhotos } from "@/components/ProductPhotos";
import { doubleEntriesQuery, type Pair } from "@/lib/double-entries";

export const Route = createFileRoute("/_authenticated/double-entries")({
  head: () => pageMeta("Double entries — Mobile Shop Manager", "Phones that may have been added twice (IMEI 1 and IMEI 2)."),
  component: DoubleEntries,
});

function DoubleEntries() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: pairs = [], error, isLoading } = useQuery(doubleEntriesQuery());
  const [reason, setReason] = useState("Same phone — IMEI 2 entered as a new phone");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const canRemove = me?.role === "owner" || Boolean(me?.manager);

  async function remove(p: Pair, side: "a" | "b") {
    const removeId = side === "a" ? p.a_id : p.b_id, keepId = side === "a" ? p.b_id : p.a_id;
    const code = side === "a" ? p.a_code : p.b_code, keep = side === "a" ? p.b_code : p.a_code;
    if (!window.confirm(`Remove ${code} and keep ${keep}?\n\nOnly do this if both are the same physical phone (checked with *#06#).`)) return;
    setBusy(removeId); setMsg(null);
    const { error: e } = await db.rpc("remove_double_entry", { _remove: removeId, _keep: keepId, _reason: reason });
    setBusy("");
    setMsg(e ? { ok: false, text: e.message } : { ok: true, text: `${code} removed. ${keep} kept, with ${code}'s IMEI saved as its IMEI 2.` });
    await qc.invalidateQueries({ queryKey: ["double-entries"] });
    await qc.invalidateQueries({ queryKey: ["stock"] });
  }
  async function different(p: Pair) {
    setBusy(p.a_id + p.b_id); setMsg(null);
    const { error: e } = await db.rpc("mark_not_double", { _a: p.a_id, _b: p.b_id });
    setBusy("");
    setMsg(e ? { ok: false, text: e.message } : { ok: true, text: `${p.a_code} and ${p.b_code} marked as different phones.` });
    await qc.invalidateQueries({ queryKey: ["double-entries"] });
  }

  const side = (p: Pair, s: "a" | "b") => {
    const id = s === "a" ? p.a_id : p.b_id, code = s === "a" ? p.a_code : p.b_code, imei = s === "a" ? p.a_imei : p.b_imei;
    const status = s === "a" ? p.a_status : p.b_status, added = s === "a" ? p.a_added : p.b_added, price = s === "a" ? p.a_price : p.b_price;
    const battery = s === "a" ? p.a_battery : p.b_battery, cond = s === "a" ? p.a_condition : p.b_condition, staff = s === "a" ? p.a_staff : p.b_staff;
    const otherBattery = s === "a" ? p.b_battery : p.a_battery, otherCond = s === "a" ? p.b_condition : p.a_condition;
    return (
      <div className="flex-1 space-y-1 rounded-md border p-2 text-sm">
        <Link to="/product/$id" params={{ id }} className="font-semibold text-primary underline">{code}</Link>
        <div className="font-mono text-xs">IMEI {imei}</div>
        <div className="text-xs text-muted-foreground">{status === "in_stock" ? "In stock" : status} · {yen(price)} · added {new Date(added).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}{staff ? ` · ${staff}` : ""}</div>
        <div className="text-xs">
          <span className={battery && otherBattery && battery !== otherBattery ? "font-semibold text-emerald-700" : ""}>Battery {battery || "—"}</span>
          {" · "}
          <span className={cond && otherCond && cond !== otherCond ? "font-semibold text-emerald-700" : ""}>{cond}</span>
        </div>
        <ProductPhotos productId={id} size="lg" />
        {canRemove && status !== "sold" && (
          <Button size="sm" variant="destructive" disabled={busy !== ""} onClick={() => void remove(p, s)}>{busy === id ? "Removing…" : `Same phone — remove ${code}`}</Button>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold">Possible double entries</h1>
      <div className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm">
        <p>Most phones have <strong>two IMEIs</strong> (dual SIM / eSIM). If a phone was added once with IMEI 1 and again with IMEI 2, it shows here.</p>
        <p>These pairs have the same shop, model, storage, colour and IMEI model code. They can also be two different phones of the same model, so <strong>check the phone</strong>: dial <strong>*#06#</strong> (or Settings → General → About). If both numbers appear on one phone, it is the same phone.</p>
        {!canRemove && <p className="font-semibold">Only the owner or a manager can remove an entry. Tell them the product codes.</p>}
      </div>
      {canRemove && <label className="block space-y-1 text-sm">Reason saved with each removal<Input value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
      {msg && <p role="status" className={`text-sm font-semibold ${msg.ok ? "text-primary" : "text-destructive"}`}>{msg.text}</p>}
      {error && <p role="alert" className="text-destructive">{(error as Error).message}</p>}
      {isLoading ? <p className="text-muted-foreground">Checking…</p> : pairs.length === 0 && !error ? <p className="text-muted-foreground">No possible double entries. 👍</p> : (
        <>
          <p className="text-sm text-muted-foreground">{pairs.length} pair{pairs.length === 1 ? "" : "s"} to check</p>
          <ul className="space-y-3">
            {pairs.map((p) => (
              <li key={p.a_id + p.b_id} className={`space-y-2 rounded-lg border p-3 ${p.certain ? "border-destructive" : ""}`}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold">{p.model} {p.storage} {p.color}</span>
                  <span className="text-xs text-muted-foreground">{p.shop}</span>
                  {p.certain && <span className="rounded bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive">Same phone (IMEI 2 matches)</span>}
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">{side(p, "a")}{side(p, "b")}</div>
                {!p.certain && p.a_battery && p.b_battery && p.a_battery !== p.b_battery && <p className="text-xs font-semibold text-emerald-700">Battery readings differ — most likely two different phones.</p>}
                {!p.certain && <Button size="sm" variant="outline" disabled={busy !== ""} onClick={() => void different(p)}>Checked — these are different phones</Button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
