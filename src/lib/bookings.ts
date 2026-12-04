import { queryOptions } from "@tanstack/react-query";
import { db } from "@/lib/catalog";

export type Booking = { product_id: string; customer: string; customer_phone: string; note: string; booked_until: string; shop_id: string | null; advance_amount?: number; advance_method?: string | null; created_at?: string };

/** Phones booked for a customer right now (expired bookings are ignored). Keyed by product id. */
export const bookingsQuery = queryOptions({
  queryKey: ["bookings"],
  staleTime: 30_000,
  queryFn: async (): Promise<Record<string, Booking>> => {
    let { data, error } = await db.from("product_bookings").select("product_id, customer, customer_phone, note, booked_until, shop_id, advance_amount, advance_method, created_at").gt("booked_until", new Date().toISOString());
    if (error) ({ data, error } = await db.from("product_bookings").select("product_id, customer, customer_phone, note, booked_until, shop_id").gt("booked_until", new Date().toISOString()));
    if (error) return {}; // database update not run yet
    return Object.fromEntries(((data ?? []) as Booking[]).map((b) => [b.product_id, b]));
  },
});

/** How many days a phone may be booked (owner sets it; default 5). */
export const bookingDaysQuery = queryOptions({
  queryKey: ["booking-max-days"],
  staleTime: 5 * 60_000,
  queryFn: async () => {
    const { data, error } = await db.from("app_settings").select("booking_max_days").eq("id", true).maybeSingle();
    return error ? 5 : Number((data as { booking_max_days?: number } | null)?.booking_max_days ?? 5);
  },
});

export const advanceText = (b: Booking) => (b.advance_amount ? `Advance ¥${b.advance_amount.toLocaleString("ja-JP")} paid${b.advance_method ? ` (${b.advance_method})` : ""}` : "");

export const bookedText = (b: Booking) =>
  `Booked for ${b.customer} until ${new Date(b.booked_until).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
