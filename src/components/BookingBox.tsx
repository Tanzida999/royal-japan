import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { db } from "@/lib/catalog";
import { meQuery } from "@/lib/app";
import { advanceText, bookedText, bookingDaysQuery, bookingsQuery } from "@/lib/bookings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const plusDays = (n: number) => { const d = new Date(Date.now() + n * 86_400_000 + 9 * 3_600_000); return d.toISOString().slice(0, 10); };
const METHODS = [["Cash", "Cash"], ["Card", "Credit card"], ["PayPay", "PayPay"], ["Bank", "Bank"]] as const;

/** Book a phone for a customer (other shops can't request or receive it; New Sale warns), with hold time and advance money. */
export function BookingBox({ productId, canBook }: { productId: string; canBook: boolean }) {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: bookings = {} } = useQuery(bookingsQuery);
  const { data: maxDays = 5 } = useQuery(bookingDaysQuery);
  const isOwner = me?.role === "owner";
  const b = bookings[productId];
  const [open, setOpen] = useState(false);
  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [days, setDays] = useState(0);
  const [day, setDay] = useState("");
  const [note, setNote] = useState("");
  const [advance, setAdvance] = useState("");
  const [method, setMethod] = useState("Cash");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [editMax, setEditMax] = useState("");

  const chosenDays = days || Math.min(3, maxDays);
  const lastDay = day || plusDays(chosenDays);
  const chips = [1, 2, 3, 5, 7, 10, 14, 30].filter((n) => n <= maxDays);
  if (!chips.includes(maxDays)) chips.push(maxDays);

  async function book() {
    setBusy(true); setMsg("");
    // 21:00 that day (shop closing), never past the owner's limit (the database checks this too)
    const until = new Date(Math.min(new Date(`${lastDay}T21:00:00+09:00`).getTime(), Date.now() + maxDays * 86_400_000 - 60_000)).toISOString();
    const adv = Number(advance) || 0;
    let { error } = await db.rpc("book_product", { _product_id: productId, _customer: customer, _customer_phone: phone, _until: until, _note: note, _advance: adv, _advance_method: adv ? method : null });
    if (error && /function .*book_product|PGRST202/.test(error.message + (error as { code?: string }).code)) {
      ({ error } = await db.rpc("book_product", { _product_id: productId, _customer: customer, _customer_phone: phone, _until: until, _note: [note, adv ? `Advance ¥${adv} ${method}` : ""].filter(Boolean).join(" · ") }));
    }
    setBusy(false);
    if (error) return setMsg(/book_product/.test(error.message) ? "Ask the owner to run the booking database update." : error.message);
    setOpen(false); setCustomer(""); setPhone(""); setNote(""); setAdvance(""); setDay(""); setDays(0);
    await qc.invalidateQueries({ queryKey: ["bookings"] });
    await qc.invalidateQueries({ queryKey: ["phone-timeline", productId] });
  }
  async function unbook() {
    const adv = b?.advance_amount ? `\n\nThe customer paid an advance of ¥${b.advance_amount.toLocaleString("ja-JP")} — give it back or keep it as agreed.` : "";
    if (!window.confirm(`End this booking? Other shops will be able to request the phone again.${adv}`)) return;
    setBusy(true); setMsg("");
    const { error } = await db.rpc("unbook_product", { _product_id: productId, _reason: "Booking ended" });
    setBusy(false);
    if (error) return setMsg(error.message);
    await qc.invalidateQueries({ queryKey: ["bookings"] });
  }
  async function saveMax() {
    const n = Number(editMax);
    const { error } = await db.rpc("set_booking_max_days", { _days: n });
    if (error) return setMsg(error.message);
    setEditMax(""); setMsg(`Bookings can now be held up to ${n} days`);
    await qc.invalidateQueries({ queryKey: ["booking-max-days"] });
  }

  function startEdit() {
    if (!b) return;
    setCustomer(b.customer); setPhone(b.customer_phone ?? ""); setNote(b.note ?? "");
    setAdvance(b.advance_amount ? String(b.advance_amount) : ""); setMethod(b.advance_method ?? "Cash");
    setDay(new Date(new Date(b.booked_until).getTime() + 9 * 3_600_000).toISOString().slice(0, 10)); setDays(0);
    setMsg(""); setOpen(true);
  }
  if (b && !open) {
    return (
      <div className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
        <p className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4" /> {bookedText(b)}</p>
        {b.advance_amount ? <p className="font-semibold">💴 {advanceText(b)} — take only the rest when selling</p> : null}
        {(b.customer_phone || b.note) && <p>{[b.customer_phone, b.note].filter(Boolean).join(" · ")}</p>}
        <p className="text-xs">Other shops cannot request it and it cannot be sent away. Selling it ends the booking.</p>
        {canBook && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={startEdit}>✎ Edit booking</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void unbook()}>End booking</Button>
          </div>
        )}
        {msg && <p className="text-destructive">{msg}</p>}
      </div>
    );
  }
  if (!canBook) return null;
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}><CalendarClock /> Book for a customer</Button>;
  return (
    <div className="space-y-3 rounded-lg border p-3 text-sm">
      <p className="font-semibold">{b ? `Edit booking (${b.customer})` : "Book this phone for a customer"}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1">Customer name<Input value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)} /></label>
        <label className="space-y-1">Phone (optional)<Input value={phone} maxLength={30} inputMode="tel" onChange={(e) => setPhone(e.target.value)} /></label>
      </div>
      <div className="space-y-1">
        <p>Hold for <span className="text-muted-foreground">(max {maxDays} day{maxDays === 1 ? "" : "s"})</span></p>
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((n) => <Button key={n} type="button" size="sm" variant={!day && chosenDays === n ? "default" : "outline"} onClick={() => { setDays(n); setDay(""); }}>{n} day{n === 1 ? "" : "s"}</Button>)}
          <Input type="date" className="h-9 w-40" aria-label="Or pick the last day" value={day} min={plusDays(0)} max={plusDays(maxDays)} onChange={(e) => setDay(e.target.value)} />
        </div>
        <p className="text-xs text-muted-foreground">Held until {lastDay} 21:00.</p>
      </div>
      <div className="space-y-1">
        <p>Advance paid by the customer (optional)</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Input className="h-9 w-32 text-right" inputMode="numeric" placeholder="¥0" value={advance} onChange={(e) => setAdvance(e.target.value.replace(/\D/g, "").slice(0, 8))} />
          {Number(advance) > 0 && METHODS.map(([v, l]) => <Button key={v} type="button" size="sm" variant={method === v ? "default" : "outline"} onClick={() => setMethod(v)}>{l}</Button>)}
        </div>
      </div>
      <label className="block space-y-1">Note (optional)<Input value={note} maxLength={300} placeholder="Colour / what was agreed" onChange={(e) => setNote(e.target.value)} /></label>
      {msg && <p className="text-destructive">{msg}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || !customer.trim()} onClick={() => void book()}>{busy ? "Saving…" : b ? "Save booking" : "Book"}</Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        {isOwner && (
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">Max hold
            <Input className="h-8 w-16" inputMode="numeric" placeholder={String(maxDays)} value={editMax} onChange={(e) => setEditMax(e.target.value.replace(/\D/g, "").slice(0, 2))} /> days
            <Button size="sm" variant="outline" disabled={!editMax} onClick={() => void saveMax()}>Set</Button>
          </span>
        )}
      </div>
    </div>
  );
}
