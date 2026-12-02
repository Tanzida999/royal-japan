import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { History } from "lucide-react";
import { db } from "@/lib/catalog";
import { normalizeScan } from "@/lib/imei-scan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraScan } from "@/components/CameraScan";

type Hit = { id: string; product_code: string | null; imei: string; status: string; model: string; shop: string | null };

/** Find any phone ever entered (in stock, in transit, sold) by IMEI 1/2 or product code and open its history. */
export function PhoneLookup() {
  const nav = useNavigate();
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  async function find(raw: string) {
    const c = normalizeScan(raw) || raw.trim();
    if (!c) return;
    setMsg("Searching…"); setHits([]);
    const { data, error } = await db.rpc("lookup_product", { _code: c });
    if (error) return setMsg(/lookup_product/.test(error.message) ? "Ask the owner to run the phone-history database update." : error.message);
    const list = (data ?? []) as Hit[];
    if (list.length === 1) { setMsg(""); setCode(""); return void nav({ to: "/product/$id", params: { id: list[0]!.id } }); }
    setHits(list); setMsg(list.length ? "" : `No phone with ${c} was ever entered.`);
  }
  return (
    <div className="w-full space-y-1 sm:w-auto">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void find(code); }}>
        <Input className="w-full sm:w-56" placeholder="Phone history: IMEI / code (sold too)" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Look up any phone" />
        <Button type="submit" variant="outline" size="sm"><History /> History</Button>
        <CameraScan label="Scan" title="Scan any phone to see its history" onScan={(c) => { void find(c); }} />
      </form>
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
      {hits.length > 1 && (
        <ul className="rounded-md border text-sm">
          {hits.map((h) => (
            <li key={h.id}><button type="button" className="w-full p-2 text-left hover:bg-muted" onClick={() => void nav({ to: "/product/$id", params: { id: h.id } })}>{h.product_code} · {h.model} · {h.status.replace("_", " ")}{h.shop ? ` · ${h.shop}` : ""}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
