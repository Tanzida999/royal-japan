import { useQuery } from "@tanstack/react-query";
import { db } from "@/lib/catalog";
import { jstDateTime } from "@/lib/app";

type Ev = { at: string; kind: string; title: string; detail: string | null; who: string; shop: string | null };

const DOT: Record<string, string> = {
  added: "bg-primary", sale: "bg-emerald-600", transfer: "bg-amber-500", moved: "bg-amber-500",
  product_deleted: "bg-destructive", double_entry_removed: "bg-destructive", cost: "bg-violet-500",
};

/** Everything that happened to one phone, oldest first, in plain words. */
export function PhoneTimeline({ productId }: { productId: string }) {
  const { data = [], isLoading, error } = useQuery({
    queryKey: ["phone-timeline", productId],
    queryFn: async () => {
      const { data, error } = await db.rpc("product_timeline", { _product_id: productId });
      if (error) throw new Error(/product_timeline/.test(error.message) ? "Ask the owner to run the phone-history database update." : error.message);
      return (data ?? []) as Ev[];
    },
  });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  if (!data.length) return <p className="text-sm text-muted-foreground">No history recorded for this phone yet.</p>;
  return (
    <ol className="relative space-y-3 border-l pl-5">
      {data.map((e, i) => (
        <li key={i} className="relative">
          <span className={`absolute -left-[1.6rem] top-1.5 size-2.5 rounded-full ${DOT[e.kind] ?? "bg-muted-foreground"}`} aria-hidden />
          <div className="text-sm"><span className="font-semibold">{e.title}</span>{e.detail ? <span className="text-muted-foreground"> · {e.detail}</span> : null}</div>
          <div className="text-xs text-muted-foreground">{jstDateTime(e.at)} · {e.who}{e.shop ? ` · ${e.shop}` : ""}</div>
        </li>
      ))}
    </ol>
  );
}
