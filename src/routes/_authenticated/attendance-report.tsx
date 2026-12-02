import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Download, Map as MapIcon } from "lucide-react";
import { meQuery } from "@/lib/app";
import { db } from "@/lib/catalog";
import { pageMeta } from "@/lib/metadata";
import { friendlyError, hm, jstTime, KIND_LABEL, type AttEvent } from "@/lib/attendance";

const STANDARD_DAY = 480; // 8 hours (労働基準法)
const todayJst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
/** still clocked in today (not a forgotten clock-out) */
const workingNow = (d: Day) => d.open_day && d.day === todayJst();
const missingOut = (d: Day) => d.open_day && d.day !== todayJst();
const net = (d: Day) => Math.max(0, d.worked_min - d.break_min);
const over = (d: Day) => Math.max(0, net(d) - STANDARD_DAY);
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/attendance-report")({
  head: () => pageMeta("Attendance report — Mobile Shop Manager", "Monthly staff hours, time outside the shop and missed clock-outs."),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.role !== "owner" && !me?.manager) throw redirect({ to: "/attendance" });
  },
  component: Report,
});

type Day = { staff_id: string; name: string; staff_code: string; day: string; first_in: string | null; last_out: string | null; worked_min: number; break_min: number; outside_min: number; extra_outside_min: number; untracked_min: number; open_day: boolean; outside_fence: boolean | null; manual: boolean | null };
type Totals = { worked: number; brk: number; net: number; over: number; outside: number; extra: number; untracked: number; open: number };
type Ev = AttEvent & { id: string; staff_id: string; lat: number | null; lng: number | null; note: string };
type Pt = { at: string; lat: number; lng: number; in_fence: boolean | null; distance_m: number | null };

const thisMonth = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
const weekday = (d: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${d}T12:00:00+09:00`).getUTCDay()];

function Report() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(thisMonth());
  const [open, setOpen] = useState<string>("");
  const [dayView, setDayView] = useState<{ staff_id: string; name: string; day: string } | null>(null);
  const [fix, setFix] = useState<{ staff_id: string; name: string; day: string } | null>(null);
  const [message, setMessage] = useState("");

  const { data: rows = [], error, isLoading } = useQuery({
    queryKey: ["attendance-month", month],
    queryFn: async () => {
      const { data, error: e } = await db.rpc("attendance_month", { _month: `${month}-01` });
      if (e) throw new Error(friendlyError(e.message));
      return data as Day[];
    },
  });

  // full time / part time per staff member
  const { data: types = {} } = useQuery({
    queryKey: ["staff-types"],
    queryFn: async () => {
      const { data } = await db.rpc("staff_names");
      return Object.fromEntries(((data ?? []) as { id: string; employment_type?: string }[]).map((x) => [x.id, x.employment_type ?? "full_time"])) as Record<string, string>;
    },
  });
  const [fType, setFType] = useState("");
  const typeLabel = (id: string) => (types[id] === "part_time" ? "Part time" : "Full time");

  const allStaff = useMemo(() => {
    const m = new Map<string, { id: string; name: string; code: string; days: Day[]; now: string | null } & Totals>();
    for (const r of rows) {
      const s = m.get(r.staff_id) ?? { id: r.staff_id, name: r.name, code: r.staff_code, days: [], now: null, worked: 0, brk: 0, net: 0, over: 0, outside: 0, extra: 0, untracked: 0, open: 0 };
      s.days.push(r); s.worked += r.worked_min; s.brk += r.break_min; s.net += net(r); s.over += over(r);
      s.outside += r.outside_min; s.extra += r.extra_outside_min; s.untracked += r.untracked_min; if (missingOut(r)) s.open += 1; if (workingNow(r)) s.now = r.first_in;
      m.set(r.staff_id, s);
    }
    return [...m.values()];
  }, [rows]);
  const staff = allStaff.filter((s) => !fType || (types[s.id] ?? "full_time") === fType);

  function csv() {
    const head = ["Staff", "Code", "Type", "Date", "Day", "Clock in", "Clock out", "Clocked (h:mm)", "Break allowed", "Work hours", "Overtime (over 8 h)", "Outside shop", "Extra outside (over break)", "Not tracked", "Missing clock-out", "Clock in/out outside shop", "Fixed by manager"];
    const lines = rows.filter((r) => !fType || (types[r.staff_id] ?? "full_time") === fType).map((r) => [r.name, r.staff_code, typeLabel(r.staff_id), r.day, weekday(r.day), jstTime(r.first_in), jstTime(r.last_out), hm(r.worked_min), hm(r.break_min), hm(net(r)), hm(over(r)), hm(r.outside_min), hm(r.extra_outside_min), hm(r.untracked_min), missingOut(r) ? "YES" : workingNow(r) ? "Working now" : "", r.outside_fence ? "YES" : "", r.manual ? "YES" : ""]);
    const total = staff.map((s) => [s.name, s.code, typeLabel(s.id), "TOTAL", `${s.days.length} days`, "", "", hm(s.worked), hm(s.brk), hm(s.net), hm(s.over), hm(s.outside), hm(s.extra), hm(s.untracked), s.open || "", "", ""]);
    const text = [head, ...lines, [], ...total].map((l) => l.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
    a.download = `attendance-${month}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  async function resetDevice(id: string, name: string) {
    setMessage("");
    const { error: e } = await db.rpc("reset_attendance_device", { _staff_id: id });
    setMessage(e ? friendlyError(e.message) : `Fingerprint reset for ${name}. They can set it up again on their phone.`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-2xl font-bold">Attendance report</h1>
        <label className="text-sm">Staff <select className="field w-36" value={fType} onChange={(e) => setFType(e.target.value)}><option value="">All</option><option value="full_time">Full time</option><option value="part_time">Part time</option></select></label>
        <label className="text-sm">Month <Input type="month" className="w-44" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} /></label>
        <Button variant="outline" disabled={!rows.length} onClick={csv}><Download /> Download CSV</Button>
      </div>
      {message && <p role="status" className="text-sm text-primary">{message}</p>}
      {error && <p role="alert" className="text-destructive">{(error as Error).message}</p>}
      {isLoading ? <p className="text-muted-foreground">Loading…</p> : staff.length === 0 ? <p className="text-muted-foreground">{allStaff.length ? "No attendance for this group this month." : "No attendance this month."}</p> : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left"><tr><th className="p-2">Staff</th><th className="p-2">Days / time</th><th className="p-2">Work hours</th><th className="p-2">Overtime</th><th className="p-2">Outside shop</th><th className="p-2">Extra outside</th><th className="p-2">Not tracked</th><th className="p-2">Notes</th><th className="p-2" /></tr></thead>
            <tbody>
              {staff.map((s) => (
                <Fragment key={s.id}>
                  <tr className="cursor-pointer border-t hover:bg-muted/50" onClick={() => setOpen(open === s.id ? "" : s.id)}>
                    <td className="p-2 font-semibold">{open === s.id ? <ChevronDown className="inline size-4" /> : <ChevronRight className="inline size-4" />} {s.name} <span className="text-xs text-muted-foreground">{s.code}</span> <span className={`ml-1 rounded px-1.5 py-0.5 text-xs ${types[s.id] === "part_time" ? "bg-amber-100 text-amber-900" : "bg-muted text-muted-foreground"}`}>{typeLabel(s.id)}</span></td>
                    <td className="p-2">{s.days.length} days</td>
                    <td className="p-2 font-mono">{hm(s.net)}</td>
                    <td className="p-2 font-mono">{s.over ? hm(s.over) : "—"}</td>
                    <td className="p-2 font-mono">{hm(s.outside)}</td>
                    <td className={`p-2 font-mono ${s.extra ? "font-semibold text-destructive" : ""}`}>{hm(s.extra)}</td>
                    <td className="p-2 font-mono text-muted-foreground">{hm(s.untracked)}</td>
                    <td className="p-2 text-xs">
                      {s.now && <span className="mr-1 inline-block rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">● Working now · in {jstTime(s.now)}</span>}
                      {s.open > 0 && <span className="inline-block rounded bg-destructive/10 px-1.5 py-0.5 font-semibold text-destructive">{s.open} forgot to clock out</span>}
                    </td>
                    <td className="p-2 text-right"><Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); void resetDevice(s.id, s.name); }}>Reset fingerprint</Button></td>
                  </tr>
                  {open === s.id && s.days.map((d) => (
                    <tr key={d.day} className="border-t bg-muted/20">
                      <td className="p-2 pl-8">{d.day.slice(5)} ({weekday(d.day)})</td>
                      <td className="p-2 font-mono" colSpan={1}>{jstTime(d.first_in)}–{workingNow(d) ? "now" : missingOut(d) && !d.last_out ? "?" : jstTime(d.last_out)}</td>
                      <td className="p-2 font-mono" title={`Clocked ${hm(d.worked_min)} − break ${hm(d.break_min)}`}>{hm(net(d))}</td>
                      <td className="p-2 font-mono">{over(d) ? hm(over(d)) : ""}</td>
                      <td className="p-2 font-mono">{hm(d.outside_min)}</td>
                      <td className={`p-2 font-mono ${d.extra_outside_min ? "font-semibold text-destructive" : ""}`}>{d.extra_outside_min ? hm(d.extra_outside_min) : ""}</td>
                      <td className="p-2 font-mono text-muted-foreground">{d.untracked_min ? hm(d.untracked_min) : ""}</td>
                      <td className="p-2 text-xs">
                        {workingNow(d) && <span className="mr-1 rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">Working now · waiting for clock-out</span>}
                        {missingOut(d) && <span className="mr-1 rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">Forgot to clock out</span>}
                        {d.outside_fence && <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">Outside shop area</span>}
                        {d.manual && <span className="rounded bg-muted px-1.5 py-0.5">Fixed</span>}
                      </td>
                      <td className="space-x-1 p-2 text-right whitespace-nowrap">
                        <Button size="sm" variant="outline" onClick={() => setDayView({ staff_id: s.id, name: s.name, day: d.day })}><MapIcon /> Details</Button>
                        <Button size="sm" variant="ghost" onClick={() => setFix({ staff_id: s.id, name: s.name, day: d.day })}>Add missed</Button>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FingerprintPhones onMessage={setMessage} />
      <div className="space-y-1 text-xs text-muted-foreground">
        <p><strong>Work hours</strong> = clock in → clock out, minus the break allowed by Japanese law (45 min over 6 h, 60 min over 8 h). <strong>Overtime</strong> = work hours over 8 h a day.</p>
        <p><strong>Outside shop</strong> = time the phone was outside the shop area while clocked in. <strong>Extra outside</strong> = outside time beyond the allowed break (time wasted outside).</p>
        <p><strong>Not tracked</strong> = time with no location because the app was closed or the phone was locked while the staff member moved. Time between two readings in the same place counts as that place.</p>
        <p>A day with no clock-out counts 0 hours until you add the missed clock-out. Times are Japan time.</p>
      </div>
      {dayView && <DayDetail {...dayView} onClose={() => setDayView(null)} />}
      {fix && <FixDialog {...fix} onClose={() => setFix(null)} onSaved={() => { setFix(null); void qc.invalidateQueries({ queryKey: ["attendance-month"] }); }} />}
    </div>
  );
}

const dayRange = (day: string) => [new Date(`${day}T00:00:00+09:00`).toISOString(), new Date(`${day}T23:59:59.999+09:00`).toISOString()];

function DayDetail({ staff_id, name, day, onClose }: { staff_id: string; name: string; day: string; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ["attendance-day", staff_id, day],
    queryFn: async () => {
      const [from, to] = dayRange(day);
      const { data: ev, error } = await db.from("attendance_events").select("*").eq("staff_id", staff_id).gte("at", from).lte("at", to).order("at");
      if (error) throw error;
      const { data: pts } = await db.from("attendance_points").select("at, lat, lng, in_fence, distance_m").eq("staff_id", staff_id).gte("at", from).lte("at", to).order("at").limit(2000);
      return { ev: ev as Ev[], pts: (pts ?? []) as Pt[] };
    },
  });
  // periods outside the shop: consecutive readings outside the area
  const away = useMemo(() => {
    const out: Pt[][] = [];
    let cur: Pt[] | null = null;
    for (const p of data?.pts ?? []) {
      if (p.in_fence === false) { if (!cur) out.push((cur = [])); cur.push(p); } else cur = null;
    }
    return out;
  }, [data]);
  const route = (p: Pt[]) => {
    const step = Math.max(1, Math.ceil(p.length / 10)); // Google Maps allows ~10 stops in a link
    const pick = p.filter((_, i) => i % step === 0); if (pick[pick.length - 1] !== p[p.length - 1]) pick.push(p[p.length - 1]);
    return pick.length === 1 ? `https://www.google.com/maps?q=${pick[0].lat},${pick[0].lng}` : `https://www.google.com/maps/dir/${pick.map((x) => `${x.lat.toFixed(5)},${x.lng.toFixed(5)}`).join("/")}`;
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogTitle>{name} · {day}</DialogTitle>
        {isLoading ? <p className="text-muted-foreground">Loading…</p> : (
          <ul className="divide-y rounded-lg border text-sm">
            {data?.ev.map((e) => (
              <li key={e.id} className="space-y-1 p-3">
                <div className="flex gap-3"><span className="w-14 font-mono">{jstTime(e.at)}</span><span className="mr-auto font-medium">{KIND_LABEL[e.kind]}{e.reason ? ` · ${e.reason}` : ""}</span>
                  {e.lat != null && <a className="text-primary underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${e.lat},${e.lng}`}>Map</a>}</div>
                <div className="pl-[4.25rem] text-xs text-muted-foreground">
                  {e.manual ? `Added by manager: ${e.note}` : e.distance_m != null ? `${e.distance_m} m from shop${e.in_fence === false ? " (outside shop area)" : ""}` : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!isLoading && (
          <div className="space-y-2 text-sm">
            <h3 className="font-semibold">Outside the shop</h3>
            <p className="text-xs text-muted-foreground">{data?.pts.length ?? 0} location readings this day.</p>
            {away.length === 0 ? <p className="text-muted-foreground">No readings outside the shop area.</p> : (
              <ul className="divide-y rounded-lg border">
                {away.map((p, i) => (
                  <li key={i} className="flex gap-3 p-3">
                    <span className="font-mono">{jstTime(p[0].at)}–{jstTime(p[p.length - 1].at)}</span>
                    <span className="mr-auto text-xs text-muted-foreground">{p.length} readings · up to {Math.max(...p.map((x) => x.distance_m ?? 0))} m from shop</span>
                    <a className="text-primary underline" target="_blank" rel="noreferrer" href={route(p)}>Map</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FixDialog({ staff_id, name, day, onClose, onSaved }: { staff_id: string; name: string; day: string; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<AttEvent["kind"]>("clock_out");
  const [time, setTime] = useState("17:00");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    const { error: e } = await db.rpc("attendance_add_manual", { _staff_id: staff_id, _kind: kind, _at: new Date(`${day}T${time}:00+09:00`).toISOString(), _note: note });
    setBusy(false);
    if (e) return setError(friendlyError(e.message));
    onSaved();
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <DialogTitle>Add missed punch · {name} · {day}</DialogTitle>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-sm">What<select className="field" value={kind} onChange={(e) => setKind(e.target.value as AttEvent["kind"])}>{(["clock_in", "clock_out"] as AttEvent["kind"][]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>
          <label className="space-y-1 text-sm">Time (Japan)<Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
        </div>
        <label className="space-y-1 text-sm">Reason (saved in the activity log)<Input value={note} maxLength={300} placeholder="Forgot to clock out — confirmed with staff" onChange={(e) => setNote(e.target.value)} /></label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2"><Button disabled={busy || note.trim().length < 3 || !time} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button><Button variant="ghost" onClick={onClose}>Cancel</Button></div>
      </DialogContent>
    </Dialog>
  );
}

function FingerprintPhones({ onMessage }: { onMessage: (m: string) => void }) {
  const qc = useQueryClient();
  const { data = [] } = useQuery({
    queryKey: ["attendance-devices"],
    queryFn: async () => {
      const { data: devs, error } = await db.from("attendance_devices").select("staff_id, label, created_at").order("created_at");
      if (error) return [];
      const ids = [...new Set((devs ?? []).map((d: { staff_id: string }) => d.staff_id))];
      const { data: people } = ids.length ? await db.from("profiles").select("id, name, staff_code").in("id", ids) : { data: [] };
      const byId = new Map((people ?? []).map((p: { id: string; name: string; staff_code: string }) => [p.id, p]));
      return (devs ?? []).map((d: { staff_id: string; label: string; created_at: string }) => ({ ...d, person: byId.get(d.staff_id) }));
    },
  });
  async function reset(id: string, name: string) {
    if (!window.confirm(`Reset the fingerprint phone of ${name}? They must set it up again on their phone.`)) return;
    const { error } = await db.rpc("reset_attendance_device", { _staff_id: id });
    onMessage(error ? friendlyError(error.message) : `Fingerprint reset for ${name}. They can now set it up again on their phone.`);
    await qc.invalidateQueries({ queryKey: ["attendance-devices"] });
  }
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <h2 className="font-semibold">Fingerprint phones</h2>
      <p className="text-xs text-muted-foreground">Each staff member can clock in only from the phone (and browser) where they set up their fingerprint. If they changed phone, or their phone says "no passkey for this site", press Reset and let them set it up again.</p>
      {data.length === 0 ? <p className="text-sm text-muted-foreground">Nobody has set up a fingerprint yet.</p> : (
        <ul className="divide-y text-sm">
          {data.map((d) => (
            <li key={d.staff_id} className="flex items-center gap-3 py-2">
              <span className="mr-auto"><strong>{d.person?.name ?? "Staff"}</strong> <span className="text-xs text-muted-foreground">{d.person?.staff_code} · {d.label}</span></span>
              <Button size="sm" variant="outline" onClick={() => void reset(d.staff_id, d.person?.name ?? "this staff member")}>Reset</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
