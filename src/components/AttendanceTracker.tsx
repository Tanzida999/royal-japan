import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { db } from "@/lib/catalog";
import { myAttendanceQuery } from "@/lib/attendance";

const EVERY_MS = 120_000;

/**
 * While the signed-in person is clocked in, any open page of the app saves the phone's location about every 2 minutes.
 * The server decides inside / outside the shop. Nothing is sent when clocked out, and browsers stop it while the phone
 * is locked or the app is closed (that time shows as "not tracked" in the report).
 */
export function AttendanceTracker() {
  const { data } = useQuery(myAttendanceQuery);
  const onDuty = Boolean(data && data.state !== "off");
  const last = useRef(0);

  useEffect(() => {
    if (!onDuty || typeof navigator === "undefined" || !navigator.geolocation) return;
    let watch: number | null = null;
    const send = (pos: GeolocationPosition) => {
      if (Date.now() - last.current < EVERY_MS) return;
      last.current = Date.now();
      void db.rpc("attendance_track", { _lat: pos.coords.latitude, _lng: pos.coords.longitude, _accuracy: pos.coords.accuracy });
    };
    const start = () => {
      if (watch != null || document.visibilityState !== "visible") return;
      watch = navigator.geolocation.watchPosition(send, () => undefined, { enableHighAccuracy: true, maximumAge: 60_000, timeout: 60_000 });
    };
    const stop = () => { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; };
    const onVis = () => (document.visibilityState === "visible" ? start() : stop());
    start();
    // watchPosition only fires when the phone moves; ask again on a timer so a staff member standing still is still recorded
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") navigator.geolocation.getCurrentPosition(send, () => undefined, { enableHighAccuracy: true, maximumAge: 60_000, timeout: 30_000 });
    }, EVERY_MS);
    document.addEventListener("visibilitychange", onVis);
    return () => { stop(); window.clearInterval(timer); document.removeEventListener("visibilitychange", onVis); };
  }, [onDuty]);

  if (!onDuty) return null;
  return (
    <span className="hidden items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 sm:inline-flex" title="You are clocked in. Your location is saved while the app is open.">
      <MapPin className="size-3" aria-hidden="true" /> At work
    </span>
  );
}
