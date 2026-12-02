import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { db } from "@/lib/catalog";
import { bookedText, bookingsQuery } from "@/lib/bookings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const plusDays = (n: number) => { const d = new Date(Date.now() + n * 86_400_000 + 9 * 3_600_000); return d.toISOString().slice(0, 10); };

/** Book a phone for a customer (other shops can't request it; New Sale warns), or end the booking. */
export function BookingBox({ productId, canBook }: { productId: string; canBook: boolean }) {
  const qc = useQueryClient();
  const { data: bookings = {} } = useQuery(bookingsQuery);
  const b = bookings[productId];
  const [open, setOpen] = useState(false);
  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [day, setDay] = useState(plusDays(3));
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function book() {
    setBusy(true); setMsg("");
    // end of that shop day, but never more than 5 days from now (the database checks this too)
    const until = new Date(Math.min(new Date(`${day}T21:00:00+09:00`).getTime(), Date.now() + 5 * 86_400_000 - 60_000)).toISOString();
    const { error } = await db.rpc("book_product", { _product_id: productId, _customer: customer, _customer_phone: phone, _until: until, _note: note });
    setBusy(false);
    if (error) return setMsg(/book_product/.test(error.message) ? "Ask the owner to run the booking database update." : error.message);
    setOpen(false); setCustomer(""); setPhone(""); setNote("");
    await qc.invalidateQueries({ queryKey: ["bookings"] });
    await qc.invalidateQueries({ queryKey: ["phone-timeline", productId] });
  }
  async function unbook() {
    if (!window.confirm("End this booking? Other shops will be able to request the phone again.")) return;
    setBusy(true); setMsg("");
    const { error } = await db.rpc("unbook_product", { _product_id: productId, _reason: "Booking ended" });
    setBusy(false);
    if (error) return setMsg(error.message);
    await qc.invalidateQueries({ queryKey: ["bookings"] });
  }

  if (b) {
    return (
      <div className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
        <p className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4" /> {bookedText(b)}</p>
        {(b.customer_phone || b.note) && <p>{[b.customer_phone, b.note].filter(Boolean).join(" · ")}</p>}
        <p className="text-xs">Other shops cannot request it. Selling it ends the booking.</p>
        {canBook && <Button size="sm" variant="outline" disabled={busy} onClick={() => void unbook()}>End booking</Button>}
        {msg && <p className="text-destructive">{msg}</p>}
      </div>
    );
  }
  if (!canBook) return null;
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}><CalendarClock /> Book for a customer</Button>;
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-semibold">Book this phone for a customer</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1">Customer name<Input value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)} /></label>
        <label className="space-y-1">Phone (optional)<Input value={phone} maxLength={30} inputMode="tel" onChange={(e) => setPhone(e.target.value)} /></label>
        <label className="space-y-1">Booked until (max 5 days)<Input type="date" value={day} min={plusDays(0)} max={plusDays(5)} onChange={(e) => setDay(e.target.value)} /></label>
        <label className="space-y-1">Note (optional)<Input value={note} maxLength={300} placeholder="Deposit ¥10,000 paid" onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      {msg && <p className="text-destructive">{msg}</p>}
      <div className="flex gap-2">
        <Button disabled={busy || !customer.trim() || !day} onClick={() => void book()}>{busy ? "Saving…" : "Book"}</Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
