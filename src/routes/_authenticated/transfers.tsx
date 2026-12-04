import { normalizeScan } from "@/lib/imei-scan";
import { pageMeta } from "@/lib/metadata";
import { useCurrentShop, settingsQuery } from "@/lib/shop-context";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { jstDateTime, meQuery, shopsQuery } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraScan } from "@/components/CameraScan";
import { ProductPhotos } from "@/components/ProductPhotos";

export const Route = createFileRoute("/_authenticated/transfers")({
  head: () => pageMeta("Transfers — Mobile Shop Manager", "Request, accept and receive phone transfers between shops."),
  component: Transfers,
});

type T = {
  id: string;
  product_id: string;
  from_shop_id: string;
  to_shop_id: string;
  status: string;
  requested_by: string;
  reject_reason: string | null;
  note?: string | null;
  accepted_by?: string | null;
  created_at: string;
  accepted_at: string | null;
  received_at: string | null;
  cancel_reason: string | null;
  cancelled_at: string | null;
  products: { product_code: string; imei: string; imei2?: string | null; status?: string; current_shop_id?: string | null; storage: string; color: string; models: { brand: string; model: string } | null } | null;
};

type After = { product_id: string; created_at: string; receipt_no: string | null; sale_price: number; shop_id: string | null };
const STATUSES = ["requested", "accepted", "rejected", "received", "cancelled", "expired"];

function Transfers() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const isOwner = me?.role === "owner";
  const { shopId: myShop } = useCurrentShop();
  const { data: limit = 24 } = useQuery(settingsQuery);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(timer); }, []);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fStatus, setFStatus] = useState("");
  const fShop = myShop;

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["transfers", "list"],
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transfers")
        .select("id, product_id, from_shop_id, to_shop_id, status, requested_by, accepted_by, note, reject_reason, created_at, accepted_at, received_at, cancel_reason, cancelled_at, products(product_code, imei, imei2, status, current_shop_id, storage, color, models(brand, model))")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as unknown as T[];
    },
  });

  // what happened to each received phone afterwards: still in stock, or sold (when, price, receipt)
  const receivedIds = [...new Set(rows.filter((t) => t.status === "received").map((t) => t.product_id))];
  const { data: soldMap = {} } = useQuery({
    queryKey: ["transfers", "after", receivedIds.join(",")],
    enabled: receivedIds.length > 0,
    queryFn: async () => {
      const out: Record<string, After> = {};
      for (let i = 0; i < receivedIds.length; i += 150) {
        const { data } = await supabase.from("sales").select("product_id, created_at, receipt_no, sale_price, shop_id").in("product_id", receivedIds.slice(i, i + 150));
        for (const x of (data ?? []) as After[]) out[x.product_id] = x;
      }
      return out;
    },
  });
  const [find, setFind] = useState("");
  const after = (t: T): "sold" | "in_stock" | "other" | "" => t.status !== "received" ? "" : soldMap[t.product_id] || t.products?.status === "sold" ? "sold" : t.products?.status === "in_stock" ? "in_stock" : "other";

  const shopName = (id: string) => shops.find((s) => s.id === id)?.name ?? "?";
  const phone = (t: T) => `${t.products?.models?.brand ?? ""} ${t.products?.models?.model ?? ""} ${t.products?.storage ?? ""} ${t.products?.color ?? ""}`;

  async function run(p: PromiseLike<{ error: { message: string } | null }>, ok: string) {
    setMsg(null);
    const { error } = await p;
    if (error) return setMsg({ ok: false, text: error.message });
    setMsg({ ok: true, text: ok });
    qc.invalidateQueries({ queryKey: ["transfers"] });
    qc.invalidateQueries({ queryKey: ["stock"] });
    qc.invalidateQueries({ queryKey: ["find-products"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  }

  const effectiveRows = rows.map(t => t.status === "requested" && new Date(t.created_at).getTime() + limit * 3_600_000 <= now.getTime() ? { ...t, status: "expired" } : t);
  const incoming = effectiveRows.filter((t) => t.status === "requested" && t.from_shop_id === myShop);
  const coming = effectiveRows.filter((t) => t.status === "accepted" && t.to_shop_id === myShop);
  const fq = normalizeScan(find) || find.trim().toUpperCase();
  const all = effectiveRows.filter((t) =>
    (!fStatus || (fStatus === "received · sold" ? after(t) === "sold" : fStatus === "received · in stock" ? after(t) === "in_stock" : t.status === fStatus)) &&
    (!fShop || t.from_shop_id === fShop || t.to_shop_id === fShop) &&
    (!fq || [t.products?.product_code, t.products?.imei, t.products?.imei2, t.products?.models?.model].some((v) => v && v.toUpperCase().includes(fq))));

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Transfers</h1>
      {msg && <p className={`font-semibold ${msg.ok ? "text-primary" : "text-destructive"}`}>{msg.text}</p>}

      {myShop && (
        <>
          <Section title={`Incoming requests (${incoming.length})`}>
            {incoming.map((t) => (
              <Row key={t.id} t={t} phone={phone(t)} shopName={shopName} limit={limit} now={now}>
                <IncomingActions
                  onAccept={() => run(supabase.rpc("respond_transfer", { _transfer_id: t.id, _accept: true, _reason: "" }), `Accepted ${t.products?.product_code} — now in transit`)}
                  onReject={(r) => run(supabase.rpc("respond_transfer", { _transfer_id: t.id, _accept: false, _reason: r }), `Rejected ${t.products?.product_code}`)}
                />
              </Row>
            ))}
          </Section>

          <Section title={`Coming to my shop (${coming.length})`}>
            {coming.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                <span className="mr-auto text-sm font-medium">Phones arrived? Scan each one (IMEI 1, IMEI 2 or product code).</span>
                <CameraScan
                  label="Scan arrived phones"
                  title="Scan the phone that arrived"
                  onScan={(raw) => {
                    const c = normalizeScan(raw);
                    const t = coming.find((x) => [x.products?.product_code, x.products?.imei, x.products?.imei2].some((v) => v && v.toUpperCase() === c));
                    if (!t) return `${c} is not one of the phones coming to this shop`;
                    void run(supabase.rpc("receive_transfer", { _transfer_id: t.id, _code: t.products?.imei || c }), `Received ${t.products?.product_code}`);
                    return `✓ Received ${t.products?.product_code} — scan the next phone`;
                  }}
                />
              </div>
            )}
            {coming.map((t) => (
              <Row key={t.id} t={t} phone={phone(t)} shopName={shopName} limit={limit} now={now}>
                <ReceiveScan imeis={[t.products?.imei2]} realImei={t.products?.imei ?? ""} onReceive={(c) => run(supabase.rpc("receive_transfer", { _transfer_id: t.id, _code: c }), `Received ${t.products?.product_code}`)} />
              </Row>
            ))}
          </Section>
        </>
      )}

      <Section
        title={isOwner ? `All transfers (${all.length})` : `My shop's transfers (${all.length})`}
        filters={
          <div className="flex flex-wrap gap-2">
            <Input className="w-48" placeholder="Search IMEI, code, model" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search transfers" />
            <select className="field w-44" value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="Status">
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
              <option>received · in stock</option>
              <option>received · sold</option>
            </select>
          </div>
        }
      >
        {all.map((t) => (
          <Row key={t.id} t={t} phone={phone(t)} shopName={shopName} limit={limit} now={now} after={after(t)} sale={soldMap[t.product_id]}>
            {isOwner && t.status === "accepted" && t.accepted_at && new Date(t.accepted_at).getTime() + limit * 3_600_000 < now.getTime() && <OverdueCancel onCancel={reason => run(supabase.rpc("cancel_overdue_transfer", { _transfer_id: t.id, _reason: reason }), `Cancelled ${t.products?.product_code} — returned to source shop`)} />}
            {t.status === "requested" && t.requested_by === me?.id && (
              <Button size="sm" variant="outline" onClick={() => run(supabase.rpc("cancel_transfer", { _transfer_id: t.id }), `Cancelled ${t.products?.product_code}`)}>
                Cancel
              </Button>
            )}
          </Row>
        ))}
      </Section>
    </div>
  );
}

function Section({ title, filters, children }: { title: string; filters?: React.ReactNode; children: React.ReactNode[] }) {
  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted p-2">
        <span className="mr-auto text-sm font-semibold">{title}</span>
        {filters}
      </div>
      <ul className="divide-y text-sm">
        {children.length === 0 && <li className="p-3 text-muted-foreground">None</li>}
        {children}
      </ul>
    </div>
  );
}

function Row({ t, phone, shopName, children, limit, now, after, sale }: { limit: number; now: Date; t: T; phone: string; shopName: (id: string) => string; children?: React.ReactNode; after?: string; sale?: After }) {
  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      <div className="mr-auto">
        <div>
          <Link to="/product/$id" params={{ id: t.product_id }} className="font-mono text-primary underline-offset-2 hover:underline">{t.products?.product_code}</Link> {phone}
          <span className="ml-2 rounded bg-muted px-2 py-0.5 text-xs font-semibold">{t.status}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          {shopName(t.from_shop_id)} → {shopName(t.to_shop_id)} · {t.accepted_by && t.accepted_by === t.requested_by && t.status !== "rejected" ? "sent" : "requested"} {jstDateTime(t.created_at)}
          {t.accepted_at && !(t.accepted_by && t.accepted_by === t.requested_by) && ` · ${t.status === "rejected" ? "rejected" : "accepted"} ${jstDateTime(t.accepted_at)}`}
          {t.received_at && ` · received ${jstDateTime(t.received_at)}`}
          {t.reject_reason && ` · reason: ${t.reject_reason}`}
          {t.cancel_reason && ` · cancellation: ${t.cancel_reason} · ${jstDateTime(t.cancelled_at ?? t.created_at)}`}
        </div>
        {t.note && <div className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-950">📝 {t.note}</div>}
        {after === "sold" && (
          <div className="mt-1 text-xs font-semibold text-emerald-700">
            Now: ✓ Sold{sale ? ` ${jstDateTime(sale.created_at)} · ${new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(sale.sale_price)}${sale.receipt_no ? ` · ${sale.receipt_no}` : ""}${sale.shop_id ? ` · ${shopName(sale.shop_id)}` : ""}` : ""}
          </div>
        )}
        {after === "in_stock" && (
          <div className="mt-1 text-xs font-semibold text-primary">
            Now: In stock at {shopName(t.products?.current_shop_id ?? t.to_shop_id)}{t.received_at ? ` · ${Math.max(0, Math.floor((now.getTime() - new Date(t.received_at).getTime()) / 86_400_000))} days since received` : ""}
          </div>
        )}
        {after === "other" && <div className="mt-1 text-xs font-semibold text-amber-700">Now: {(t.products?.status ?? "").replace("_", " ")}{t.products?.current_shop_id ? ` · ${shopName(t.products.current_shop_id)}` : ""}</div>}
        <div className="mt-1"><ProductPhotos productId={t.product_id} size="sm" /></div>
      </div>
      {t.status === "accepted" && t.accepted_at && <TimeRemaining start={t.accepted_at} limit={limit} now={now} />}
      {children}
    </li>
  );
}

function IncomingActions({ onAccept, onReject }: { onAccept: () => void; onReject: (reason: string) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  if (rejecting)
    return (
      <div className="flex gap-2">
        <Input className="w-48" placeholder="Reason (required)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus />
        <Button size="sm" variant="destructive" disabled={!reason.trim()} onClick={() => onReject(reason)}>Confirm reject</Button>
        <Button size="sm" variant="outline" onClick={() => setRejecting(false)}>Back</Button>
      </div>
    );
  return (
    <div className="flex gap-2">
      <Button size="sm" onClick={onAccept}>Accept</Button>
      <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>Reject</Button>
    </div>
  );
}

function ReceiveScan({ onReceive, imeis = [], realImei }: { onReceive: (code: string) => void; imeis?: (string | null | undefined)[]; realImei: string }) {
  const [code, setCode] = useState("");
  // IMEI 2 is accepted too: it is sent as the phone's main IMEI
  const send = (raw: string) => { const c = normalizeScan(raw); if (!c) return; onReceive(imeis.some((x) => x && x.toUpperCase() === c) && realImei ? realImei : c); };
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        send(code);
        setCode("");
      }}
    >
      <Input className="w-48" placeholder="Scan phone barcode" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      <Button size="sm" type="submit">Received</Button>
      <CameraScan label="Camera" title="Scan this phone's IMEI or product code" onScan={(c) => { send(c); }} />
    </form>
  );
}

function TimeRemaining({ start, limit, now }: { start: string; limit: number; now: Date }) {
  const ms = new Date(start).getTime() + limit * 3_600_000 - now.getTime();
  const minutes = Math.ceil(Math.abs(ms) / 60_000);
  return <span className={`text-sm font-semibold ${ms < 0 ? "text-destructive" : "text-primary"}`}>{ms < 0 ? "Overdue by" : "Remaining"} {Math.floor(minutes / 60)}h {minutes % 60}m</span>;
}
function OverdueCancel({ onCancel }: { onCancel: (reason: string) => void }) {
  const [open, setOpen] = useState(false); const [reason, setReason] = useState("");
  return open ? <div className="flex flex-wrap gap-2"><Input aria-label="Cancellation reason" placeholder="Cancellation reason" className="w-48" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} /><Button variant="destructive" size="sm" disabled={!reason.trim()} onClick={() => onCancel(reason)}>Confirm cancellation</Button><Button variant="outline" size="sm" onClick={() => setOpen(false)}>Back</Button></div> : <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Cancel transfer</Button>;
}
