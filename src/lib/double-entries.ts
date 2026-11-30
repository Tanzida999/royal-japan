import { db } from "@/lib/catalog";

export type Pair = {
  a_id: string; a_code: string; a_imei: string; a_imei2: string | null; a_status: string; a_added: string; a_price: number;
  b_id: string; b_code: string; b_imei: string; b_imei2: string | null; b_status: string; b_added: string; b_price: number;
  model: string; storage: string; color: string; shop: string; certain: boolean;
  a_battery?: string; b_battery?: string; a_condition?: string; b_condition?: string; a_staff?: string; b_staff?: string;
};

export const doubleEntriesQuery = (productId?: string) => ({
  queryKey: ["double-entries", productId ?? "all"],
  queryFn: async () => {
    const { data, error } = await db.rpc("possible_double_entries", productId ? { _product_id: productId } : {});
    if (error) throw new Error(/possible_double_entries|schema cache/.test(error.message) ? "Ask the owner to run the latest database update (IMEI 2)." : error.message);
    return data as Pair[];
  },
});

