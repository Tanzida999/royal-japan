import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { trackParcels, type TrackResult } from "@/lib/tracking.functions";
import { db } from "@/lib/catalog";

export type LiveTarget = { id: string; carrier: string | null; tracking_number: string | null; status: string; note: string | null };

/**
 * Live status from Japan Post (incl. EMS) for the given shipments (id = shipment id), refreshed every 10 minutes.
 * When Japan Post says delivered / problem, the shipment status is saved too (same as pressing Update).
 */
export function useParcelLive(targets: LiveTarget[]) {
  const qc = useQueryClient();
  const track = useServerFn(trackParcels);
  const list = targets.filter((s) => s.tracking_number && (s.carrier === "Japan Post" || s.carrier === "EMS")).slice(0, 40);
  const key = list.map((s) => `${s.carrier}:${s.tracking_number}`).sort().join(",");
  const { data: live = {}, isFetching, refetch } = useQuery({
    queryKey: ["parcel-live", key],
    enabled: list.length > 0,
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    queryFn: async () => {
      const res = await track({ data: { items: list.map((s) => ({ carrier: s.carrier, number: s.tracking_number! })) } });
      return Object.fromEntries(list.map((s, i) => [s.id, res[i]])) as Record<string, TrackResult>;
    },
  });
  useEffect(() => {
    for (const s of list) {
      const l = live[s.id];
      if (!l) continue;
      const next = l.state === "delivered" ? "delivered" : l.state === "problem" ? "problem" : null;
      if (!next || s.status === next || s.status === "returned") continue;
      void db.rpc("update_shipment", { _id: s.id, _status: next, _carrier: s.carrier, _tracking_number: s.tracking_number, _note: s.note ?? "" })
        .then(({ error }) => { if (!error) void qc.invalidateQueries({ queryKey: ["shipments"] }); });
    }
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  return { live, liveLoading: isFetching, refreshLive: refetch, liveCount: list.length };
}

const LIVE_CLS: Record<TrackResult["state"], string> = {
  delivered: "bg-green-100 text-green-900 border-green-300",
  moving: "bg-blue-50 text-blue-900 border-blue-200",
  problem: "bg-red-100 text-red-900 border-red-300",
  not_found: "bg-red-100 text-red-900 border-red-300",
  error: "bg-muted text-muted-foreground",
  unsupported: "bg-muted text-muted-foreground",
};

/** Carrier's live status under the tracking number: colour chip + latest place/time, tap for the full route. */
export function LiveStatus({ r, loading, open, onToggle }: { r?: TrackResult; loading: boolean; open: boolean; onToggle: () => void }) {
  if (!r) return loading ? <div className="mt-1 text-xs text-muted-foreground">Checking live status…</div> : null;
  if (r.state === "unsupported") return null;
  return (
    <div className="mt-1 max-w-64 space-y-1">
      <button type="button" onClick={onToggle} className={`w-full rounded-lg border px-2 py-1 text-left text-xs ${LIVE_CLS[r.state]}`} aria-expanded={open}>
        <span className="font-semibold">{r.state === "delivered" ? "✓ " : r.state === "problem" || r.state === "not_found" ? "⚠ " : "● "}{r.latestEn}</span>
        {(r.at || r.place) && <span className="block opacity-80">{r.at}{r.place ? ` · ${r.place}` : ""}</span>}
        {r.events.length > 0 && <span className="block underline-offset-2 opacity-80">{open ? "Hide route ▴" : `Route (${r.events.length}) ▾`}</span>}
      </button>
      {open && r.events.length > 0 && (
        <ol className="space-y-1 border-l-2 border-primary/30 pl-2 text-xs">
          {[...r.events].reverse().map((e, i) => (
            <li key={i}><span className="font-semibold">{e.status}</span>{e.detail && ` · ${e.detail}`}<span className="block text-muted-foreground">{e.at} · {e.office}{e.area ? `, ${e.area}` : ""}</span></li>
          ))}
        </ol>
      )}
    </div>
  );
}
