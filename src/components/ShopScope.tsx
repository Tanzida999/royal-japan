import { Store } from "lucide-react";
import { useCurrentShop } from "@/lib/shop-context";

/**
 * Which shop this page shows. Pages no longer have their own shop dropdown: they follow the shop picker at the top.
 * The owner gets a one-tap switch between the picked shop and all shops (it changes the top picker too).
 */
export function ShopScope({ className = "" }: { className?: string }) {
  const { shopId, setShopId, shopName, isOwner } = useCurrentShop();
  const last = typeof window === "undefined" ? "" : window.localStorage.getItem("rj-last-single-shop") ?? "";
  return (
    <div className={`flex flex-wrap items-center gap-2 text-sm ${className}`}>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 font-semibold text-primary">
        <Store className="size-4" /> {shopId ? shopName : "All shops"}
      </span>
      {isOwner && (shopId ? (
        <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => { try { localStorage.setItem("rj-last-single-shop", shopId); } catch { /* private mode */ } setShopId(""); }}>Show all shops</button>
      ) : last ? (
        <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => setShopId(last)}>Back to one shop</button>
      ) : null)}
      {isOwner && <span className="text-xs text-muted-foreground">Change the shop at the top of the page.</span>}
    </div>
  );
}
