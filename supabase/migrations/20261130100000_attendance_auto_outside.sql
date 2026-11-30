-- Attendance without "Go out / I'm back": staff only clock in and out.
-- While clocked in, any open page of the app sends the phone's location about every 2 minutes
-- (web apps can't read location while the phone is locked or the app is closed).
-- The monthly sheet works out, per day: hours, break allowed by Japanese law (45 min over 6 h, 60 min over 8 h),
-- time outside the shop, outside time beyond the break ("extra outside"), and time with no location ("not tracked").
-- Safe to run again.

alter table public.attendance_points alter column trip_id drop not null;
alter table public.attendance_points add column if not exists in_fence boolean;
alter table public.attendance_points add column if not exists distance_m integer;
create index if not exists attendance_points_staff_at on public.attendance_points (staff_id, at);

-- location sample while clocked in (state in / out). At most one every 90 seconds.
create or replace function public.attendance_track(_lat double precision, _lng double precision, _accuracy real)
returns boolean language plpgsql security definer set search_path = public as $$
declare s record; sh record;
begin
  if auth.uid() is null then raise exception 'Not allowed'; end if;
  select * into s from attendance_state(auth.uid());
  if s.state = 'off' then return false; end if;
  if _lat is null or _lng is null or coalesce(_accuracy, 9999) > 1000 then return false; end if;
  if exists (select 1 from attendance_points where staff_id = auth.uid() and at > now() - interval '90 seconds') then return false; end if;
  select x.id, x.geofence_m, att_distance(_lat, _lng, x.lat, x.lng) as dist into sh
  from shops x where x.lat is not null and works_at_shop(x.id)
  order by att_distance(_lat, _lng, x.lat, x.lng) limit 1;
  insert into attendance_points (staff_id, trip_id, lat, lng, accuracy, distance_m, in_fence)
  values (auth.uid(), s.trip_id, _lat, _lng, _accuracy, sh.dist,
          case when sh.id is null then null else sh.dist <= sh.geofence_m + least(coalesce(_accuracy, 0), 100)::integer end);
  return true;
end $$;

-- monthly hours sheet: one row per staff per JST day
drop function if exists public.attendance_month(date);
create function public.attendance_month(_month date)
returns table (staff_id uuid, name text, staff_code text, day date, first_in timestamptz, last_out timestamptz,
               worked_min integer, break_min integer, outside_min integer, extra_outside_min integer, untracked_min integer,
               open_day boolean, outside_fence boolean, manual boolean)
language sql stable security definer set search_path = public as $$
  with ev as (
    select e.*, (e.at at time zone 'Asia/Tokyo')::date as d
    from attendance_events e
    where (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager'))
      and e.at >= (date_trunc('month', _month)::timestamp at time zone 'Asia/Tokyo')
      and e.at <  ((date_trunc('month', _month) + interval '1 month')::timestamp at time zone 'Asia/Tokyo')
  ), work as (
    -- a work span runs from clock_in to the first clock_out after it on the same day
    select i.staff_id, i.d, i.at as t_in, i.in_fence as in_ok, o.at as t_out, o.in_fence as out_ok
    from ev i
    left join lateral (select at, in_fence from ev o where o.staff_id = i.staff_id and o.d = i.d and o.kind = 'clock_out' and o.at > i.at order by at limit 1) o on true
    where i.kind = 'clock_in'
  ), samp as (
    -- readings inside each closed span: clock-in, every location point, clock-out (end marker)
    select w.staff_id, w.d, w.t_in, w.t_out, s.at, s.inside, s.last
    from work w
    cross join lateral (
      select w.t_in as at, w.in_ok as inside, false as last
      union all
      select p.at, coalesce(p.in_fence, false), false from attendance_points p
       where p.staff_id = w.staff_id and p.at > w.t_in and p.at < w.t_out
      union all
      select w.t_out, w.out_ok, true
    ) s
    where w.t_out is not null
  ), seg as (
    select staff_id, d, at, inside, last,
           lead(at) over w2 as nxt, lead(inside) over w2 as nxt_inside
    from samp
    window w2 as (partition by staff_id, t_in order by at, last)
  ), part as (
    -- the time between two readings: same place at both ends → that place; otherwise 5 min of the first, the rest unknown
    select staff_id, d,
      extract(epoch from (nxt - at)) / 60 as gap,
      case when inside is null then 0 when inside = nxt_inside then extract(epoch from (nxt - at)) / 60 else least(5, extract(epoch from (nxt - at)) / 60) end as known,
      inside
    from seg where not last and nxt is not null
  ), daysum as (
    select staff_id, d,
      sum(case when not inside then known else 0 end) as away,
      sum(gap - known) as unknown
    from part group by staff_id, d
  ), hours as (
    select staff_id, d, sum(extract(epoch from (t_out - t_in)) / 60) as worked
    from work where t_out is not null group by staff_id, d
  )
  select p.id, p.name, p.staff_code, x.d,
    (select min(t_in) from work w where w.staff_id = x.staff_id and w.d = x.d),
    (select max(t_out) from work w where w.staff_id = x.staff_id and w.d = x.d),
    coalesce(h.worked, 0)::integer,
    (case when coalesce(h.worked, 0) > 480 then 60 when coalesce(h.worked, 0) > 360 then 45 else 0 end),
    coalesce(round(ds.away), 0)::integer,
    greatest(0, coalesce(round(ds.away), 0) - case when coalesce(h.worked, 0) > 480 then 60 when coalesce(h.worked, 0) > 360 then 45 else 0 end)::integer,
    coalesce(round(ds.unknown), 0)::integer,
    exists (select 1 from work w where w.staff_id = x.staff_id and w.d = x.d and t_out is null),
    bool_or(x.kind in ('clock_in', 'clock_out') and x.in_fence = false),
    bool_or(x.manual)
  from ev x
  join profiles p on p.id = x.staff_id
  left join hours h on h.staff_id = x.staff_id and h.d = x.d
  left join daysum ds on ds.staff_id = x.staff_id and ds.d = x.d
  group by p.id, p.name, p.staff_code, x.staff_id, x.d, h.worked, ds.away, ds.unknown
  order by p.name, x.d
$$;

revoke all on function public.attendance_month(date), public.attendance_track(double precision, double precision, real) from public, anon;
grant execute on function public.attendance_month(date), public.attendance_track(double precision, double precision, real) to authenticated;

notify pgrst, 'reload schema';
