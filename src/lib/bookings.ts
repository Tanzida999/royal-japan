import { queryOptions } from "@tanstack/react-query";
import { db } from "@/lib/catalog";

export type Booking = { product_id: string; customer: string; customer_phone: string; note: string; booked_until: string; shop_id: string | null };

/** Phones booked for a customer right now (expired bookings are ignored). Keyed by product id. */
export const bookingsQuery = queryOptions({
  queryKey: ["bookings"],
  staleTime: 30_000,
  queryFn: async (): Promise<Record<string, Booking>> => {
    const { data, error } = await db.from("product_bookings").select("product_id, customer, customer_phone, note, booked_until, shop_id").gt("booked_until", new Date().toISOString());
    if (error) return {}; // database update not run yet
    return Object.fromEntries(((data ?? []) as Booking[]).map((b) => [b.product_id, b]));
  },
});

export const bookedText = (b: Booking) =>
  `Booked for ${b.customer} until ${new Date(b.booked_until).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
