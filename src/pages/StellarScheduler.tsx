import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type PointerEvent,
} from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Backdrop } from "../components/Backdrop";
import { Grain } from "../effects/Grain";
import { identity } from "../content/resume";
import {
  addPretendUser,
  clearPoll,
  createPoll,
  deletePoll,
  fetchMe,
  fetchPoll,
  fetchPolls,
  localLoginHref,
  loginHref,
  logout,
  removePretendUser,
  saveProfile,
  saveVotes,
  type Person,
  type PollDetail,
  type PollKind,
  type PollSummary,
  type SchedulerUser,
} from "../scheduler/api";
import {
  addDays,
  addMonths,
  buildIcs,
  dateKey,
  dayHourRange,
  detectTimeZone,
  discordStamp,
  formatDay,
  formatHour,
  formatHourShort,
  formatSlot,
  googleCalendarUrl,
  eventColor,
  hourSlotIso,
  localHourKey,
  localInputValue,
  monthCells,
  monthTitle,
  partsInZone,
  zonedLocalToUtcMs,
  WEEKDAYS,
  weekStart,
  ZONE_CHOICES,
} from "../scheduler/time";
import "../styles/scheduler.css";

type ViewMode = "day" | "week" | "month";
type CreateInterface = "calendar" | "hours";

const BASE = "/pick-a-time";
const DEFAULT_COLOR = "#ffb547";
const GUEST_COLORS = ["#7cc4ff", "#ff8f7a", "#9be7a8", "#d4b3ff", "#ffc766", "#7ad7d1"];
const MOTION_KEY = "ss-disable-animations";

function readMotionOff(): boolean {
  try {
    return localStorage.getItem(MOTION_KEY) === "1";
  } catch {
    return false;
  }
}

function calendarPeriodLabel(view: ViewMode, cursor: string): string {
  if (view === "month") return monthTitle(cursor);
  if (view === "day") return formatDay(cursor, "UTC");
  const start = weekStart(cursor);
  return `${formatDay(start, "UTC")} – ${formatDay(addDays(start, 6), "UTC")}`;
}

function CalendarToolbar(props: {
  view: ViewMode;
  cursor: string;
  onView: (mode: ViewMode) => void;
  onShift: (direction: number) => void;
  onToday: () => void;
}) {
  return (
    <div className="ss-cal-toolbar">
      <div className="ss-views" role="group" aria-label="Calendar view">
        {(["day", "week", "month"] as ViewMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            className={props.view === mode ? "is-active" : undefined}
            onClick={() => props.onView(mode)}
          >
            {mode}
          </button>
        ))}
      </div>
      <div className="ss-cal-nav" role="group" aria-label="Calendar period">
        <button type="button" className="btn btn-ghost" aria-label="Previous period" onClick={() => props.onShift(-1)}>
          ‹
        </button>
        <strong>{calendarPeriodLabel(props.view, props.cursor)}</strong>
        <button type="button" className="btn btn-ghost" aria-label="Next period" onClick={() => props.onShift(1)}>
          ›
        </button>
        <button type="button" className="btn btn-ghost" onClick={props.onToday}>
          Today
        </button>
      </div>
    </div>
  );
}

function downloadIcs(filename: string, body: string) {
  const blob = new Blob([body], { type: "text/calendar;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(href);
}

async function fileToPicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  const scale = Math.max(size / bitmap.width, size / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
  return canvas.toDataURL("image/jpeg", 0.82);
}

function Avatar({ person, size = 28 }: { person: { name: string; picture: string | null; color: string | null }; size?: number }) {
  const color = person.color || DEFAULT_COLOR;
  if (person.picture) {
    return (
      <img
        className="ss-avatar"
        src={person.picture}
        alt=""
        width={size}
        height={size}
        style={{ borderColor: color }}
      />
    );
  }
  return (
    <span className="ss-avatar ss-avatar-fallback" style={{ width: size, height: size, background: color }}>
      {person.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function StellarScheduler() {
  const { pollId } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [user, setUser] = useState<SchedulerUser | null>(null);
  const [googleConfigured, setGoogleConfigured] = useState(true);
  const [ready, setReady] = useState(false);
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [detail, setDetail] = useState<PollDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [zone, setZone] = useState(detectTimeZone);
  const [view, setView] = useState<ViewMode>(() =>
    typeof window !== "undefined" && window.innerWidth < 760 ? "day" : "week",
  );
  const [cursor, setCursor] = useState(() => dateKey(partsInZone(new Date().toISOString(), detectTimeZone())));
  const [mine, setMine] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [actingAs, setActingAs] = useState<string | null>(null);
  const [motionOff, setMotionOff] = useState(readMotionOff);
  const [homeCursor, setHomeCursor] = useState(() => dateKey(partsInZone(new Date().toISOString(), detectTimeZone())));
  const [homeView, setHomeView] = useState<ViewMode>(() =>
    typeof window !== "undefined" && window.innerWidth < 760 ? "day" : "week",
  );
  const [homeDay, setHomeDay] = useState<string | null>(null);
  const paint = useRef<boolean | null>(null);
  const mineRef = useRef<Set<string>>(new Set());
  const actingRef = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);

  const nextPath = pollId ? `${BASE}/${pollId}` : BASE;
  const authError = params.get("auth");

  useEffect(() => {
    document.documentElement.classList.toggle("ss-no-motion", motionOff);
    try {
      localStorage.setItem(MOTION_KEY, motionOff ? "1" : "0");
    } catch {
      /* ignore quota / private mode */
    }
    return () => {
      document.documentElement.classList.remove("ss-no-motion");
    };
  }, [motionOff]);

  useEffect(() => {
    document.title = `Pick a Time · ${identity.name}`;
    if (window.location.pathname.startsWith("/stellar-scheduler")) {
      navigate(window.location.pathname.replace("/stellar-scheduler", BASE) + window.location.search, {
        replace: true,
      });
    }
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;
    fetchMe()
      .then((me) => {
        if (cancelled) return;
        setUser(me.user);
        setGoogleConfigured(me.googleConfigured);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!user || pollId) return;
    fetchPolls().then(setPolls).catch(() => setPolls([]));
  }, [user, pollId]);

  useEffect(() => {
    if (!pollId || !user) {
      setDetail(null);
      setMissing(false);
      return;
    }
    let cancelled = false;
    fetchPoll(pollId).then((result) => {
      if (cancelled) return;
      if (result === "missing" || result === "unauthorized") {
        setMissing(result === "missing");
        setDetail(null);
        return;
      }
      setDetail(result);
      const actor = actingRef.current && result.people.some((person) => person.id === actingRef.current)
        ? actingRef.current
        : user.id;
      actingRef.current = actor;
      setActingAs(actor);
      const nextMine = new Set(
        actor === user.id
          ? result.mine
          : result.votes.filter((vote) => vote.userId === actor).map((vote) => vote.startUtc),
      );
      mineRef.current = nextMine;
      setMine(nextMine);
      const first = result.slots[0];
      if (first) setCursor(dateKey(partsInZone(first, zone)));
    });
    return () => {
      cancelled = true;
    };
  }, [pollId, user, zone]);

  const grouped = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!detail) return map;
    for (const slot of detail.slots) {
      const key = dateKey(partsInZone(slot, zone));
      const list = map.get(key) ?? [];
      list.push(slot);
      map.set(key, list);
    }
    return map;
  }, [detail, zone]);

  const topSlots = useMemo(() => {
    if (!detail) return [];
    return [...detail.slots]
      .map((slot) => ({ slot, count: detail.counts[slot] ?? 0 }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.slot.localeCompare(b.slot))
      .slice(0, 8);
  }, [detail]);

  const maxCount = useMemo(() => {
    if (!detail) return 0;
    return Math.max(0, ...Object.values(detail.counts));
  }, [detail]);

  async function onCreate(payload: {
    title: string;
    timezone: string;
    slots: string[];
    color: string;
    kind: PollKind;
  }) {
    setBusy(true);
    setNotice(null);
    const result = await createPoll(payload);
    setBusy(false);
    if (!result.ok) {
      setNotice(
        payload.kind === "availability"
          ? "That availability could not be created."
          : "That event could not be created. Select at least one hour.",
      );
      return;
    }
    setCreateOpen(false);
    navigate(`${BASE}/${result.id}`);
  }

  function scheduleSave() {
    if (!pollId) return;
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const slots = [...mineRef.current];
      const actor = actingRef.current ?? undefined;
      void saveVotes(pollId, slots, actor && actor !== user?.id ? actor : undefined).then(async (ok) => {
        if (!ok) {
          setNotice("Availability did not save.");
          return;
        }
        const refreshed = await fetchPoll(pollId);
        if (refreshed !== "missing" && refreshed !== "unauthorized") setDetail(refreshed);
      });
    }, 250);
  }

  function selectActor(id: string) {
    if (!detail || !user) return;
    actingRef.current = id;
    setActingAs(id);
    const nextMine = new Set(
      detail.votes.filter((vote) => vote.userId === id).map((vote) => vote.startUtc),
    );
    mineRef.current = nextMine;
    setMine(nextMine);
  }

  function toggleSlot(slot: string, force?: boolean) {
    const next = new Set(mineRef.current);
    const on = force ?? !next.has(slot);
    if (on) next.add(slot);
    else next.delete(slot);
    mineRef.current = next;
    setMine(next);
    scheduleSave();
  }

  function onSlotPointerDown(slot: string, event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    const on = !mineRef.current.has(slot);
    paint.current = on;
    toggleSlot(slot, on);
  }

  function onSlotPointerEnter(slot: string) {
    if (paint.current == null) return;
    if (mineRef.current.has(slot) === paint.current) return;
    toggleSlot(slot, paint.current);
  }

  useEffect(() => {
    const stop = () => {
      paint.current = null;
    };
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, []);

  const zones = ZONE_CHOICES.includes(zone) ? ZONE_CHOICES : [zone, ...ZONE_CHOICES];

  return (
    <>
      <Backdrop />
      <header className="ss-bar">
        <Link className="ss-brand" to={BASE}>
          Pick a Time
        </Link>
        <div className="ss-bar-actions">
          <button
            type="button"
            className="btn btn-ghost"
            aria-pressed={motionOff}
            onClick={() => setMotionOff((value) => !value)}
          >
            {motionOff ? "Enable animations" : "Disable animations"}
          </button>
          {user ? (
            <>
              <button type="button" className="ss-profile-btn" onClick={() => setProfileOpen((v) => !v)}>
                <Avatar person={user} />
                <span className="ss-user">{user.name}</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  void logout().then(() => {
                    setUser(null);
                    setDetail(null);
                    navigate(BASE);
                  });
                }}
              >
                Sign out
              </button>
            </>
          ) : null}
        </div>
      </header>

      <main className="ss-main">
        {user && profileOpen ? (
          <ProfilePanel
            user={user}
            onSaved={(next) => {
              setUser(next);
              setProfileOpen(false);
            }}
          />
        ) : null}

        {!ready ? (
          <p className="ss-lead">Loading…</p>
        ) : !user ? (
          <section className="ss-panel ss-login">
            {authError ? <p className="ss-note">Google sign-in did not finish ({authError}).</p> : null}
            {window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1" ? (
              <a className="btn btn-primary" href={localLoginHref(nextPath)}>
                login
              </a>
            ) : !googleConfigured ? (
              <p className="ss-note">Google OAuth is not configured on this Worker yet.</p>
            ) : (
              <a className="btn btn-primary" href={loginHref(nextPath)}>
                login
              </a>
            )}
          </section>
        ) : pollId ? (
          missing ? (
            <section className="ss-panel">
              <h1 className="section-title">Meeting not found</h1>
              <Link to={BASE}>Back to meetings</Link>
            </section>
          ) : !detail ? (
            <p className="ss-lead">Loading…</p>
          ) : (
            <PollScreen
              detail={detail}
              user={user}
              actingAs={actingAs ?? user.id}
              zone={zone}
              zones={zones}
              view={view}
              cursor={cursor}
              mine={mine}
              grouped={grouped}
              topSlots={topSlots}
              maxCount={maxCount}
              notice={notice}
              onZone={setZone}
              onView={setView}
              onCursor={setCursor}
              onSlotPointerDown={onSlotPointerDown}
              onSlotPointerEnter={onSlotPointerEnter}
              onActor={selectActor}
              onAddGuest={async (name, color) => {
                if (!pollId) return;
                const ok = await addPretendUser(pollId, { name, color });
                if (!ok) {
                  setNotice("That pretend user could not be added.");
                  return;
                }
                const refreshed = await fetchPoll(pollId);
                if (refreshed !== "missing" && refreshed !== "unauthorized") setDetail(refreshed);
              }}
              onRemoveGuest={async (guestId) => {
                if (!pollId) return;
                const ok = await removePretendUser(pollId, guestId);
                if (!ok) return;
                if (actingRef.current === guestId) selectActor(user.id);
                const refreshed = await fetchPoll(pollId);
                if (refreshed !== "missing" && refreshed !== "unauthorized") setDetail(refreshed);
              }}
              onClear={() => {
                if (!pollId) return;
                void clearPoll(pollId).then(async (ok) => {
                  if (!ok) return;
                  mineRef.current = new Set();
                  setMine(new Set());
                  const refreshed = await fetchPoll(pollId);
                  if (refreshed !== "missing" && refreshed !== "unauthorized") setDetail(refreshed);
                });
              }}
              onDelete={() => {
                if (!pollId) return;
                void deletePoll(pollId).then((ok) => {
                  if (ok) navigate(BASE);
                });
              }}
            />
          )
        ) : (
          <>
            <section className="ss-panel">
              <div className="ss-home-head">
                <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
                  Schedule Event
                </button>
              </div>
              <HomeCalendar
                cursor={homeCursor}
                view={homeView}
                selected={homeDay}
                polls={polls}
                zone={zone}
                onCursor={setHomeCursor}
                onView={setHomeView}
                onSelect={(day) => setHomeDay((current) => (current === day ? null : day))}
              />
              {visibleHomePolls(polls, homeView === "day" ? homeCursor : homeDay, zone).length === 0 ? (
                <p className="ss-lead">No upcoming meetings.</p>
              ) : (
                <ul className="ss-poll-list">
                  {visibleHomePolls(polls, homeView === "day" ? homeCursor : homeDay, zone).map((poll) => (
                    <li key={poll.id} className="ss-poll-item">
                      <Link to={`${BASE}/${poll.id}`}>
                        <strong>
                          <i className="ss-poll-swatch" style={{ background: eventColor(poll) }} />
                          {poll.title}
                        </strong>
                        <span>
                          {poll.kind === "availability" ? "Availability · " : ""}
                          {formatSlot(poll.startUtc, zone)} – {formatSlot(poll.endUtc, zone)}
                        </span>
                      </Link>
                      <div className="ss-poll-item-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            void clearPoll(poll.id).then((ok) => {
                              if (ok) setNotice("Marked times cleared.");
                            });
                          }}
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            void deletePoll(poll.id).then((ok) => {
                              if (ok) setPolls((current) => current.filter((item) => item.id !== poll.id));
                            });
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {notice ? <p className="ss-note">{notice}</p> : null}
            </section>
          </>
        )}
      </main>
      {createOpen ? (
        <CreatePollModal
          zone={zone}
          zones={zones}
          userColor={user?.color || DEFAULT_COLOR}
          notice={notice}
          busy={busy}
          onClose={() => setCreateOpen(false)}
          onCreate={onCreate}
        />
      ) : null}
      <Grain />
    </>
  );
}

function ProfilePanel({
  user,
  onSaved,
}: {
  user: SchedulerUser;
  onSaved: (user: SchedulerUser) => void;
}) {
  const [name, setName] = useState(user.name);
  const [color, setColor] = useState(user.color || DEFAULT_COLOR);
  const [picture, setPicture] = useState(user.picture);
  const [error, setError] = useState<string | null>(null);

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setPicture(await fileToPicture(file));
    } catch {
      setError("That image could not be read.");
    }
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    const next = await saveProfile({ name, color, picture });
    if (!next) {
      setError("Profile did not save.");
      return;
    }
    onSaved(next);
  }

  return (
    <section className="ss-panel">
      <h2 className="ss-h2">Profile</h2>
      <form className="ss-form" onSubmit={(event) => void onSave(event)}>
        <div className="ss-profile-row">
          <Avatar person={{ name, picture, color }} size={56} />
          <div className="field">
            <label htmlFor="ss-profile-name">Name</label>
            <input id="ss-profile-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
          </div>
          <div className="field">
            <label htmlFor="ss-profile-color">Color</label>
            <input id="ss-profile-color" type="color" value={color} onChange={(event) => setColor(event.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="ss-profile-pic">Profile picture</label>
          <input id="ss-profile-pic" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void onFile(event)} />
        </div>
        {error ? <p className="ss-note">{error}</p> : null}
        <button className="btn btn-primary" type="submit">
          Save profile
        </button>
      </form>
    </section>
  );
}

function isUpcoming(poll: PollSummary): boolean {
  return Date.parse(poll.endUtc) >= Date.now();
}

function visibleHomePolls(polls: PollSummary[], day: string | null, zone: string): PollSummary[] {
  const open = polls.filter(isUpcoming);
  if (!day) return open;
  return open.filter((poll) => {
    if (poll.slots?.length) {
      return poll.slots.some((slot) => dateKey(partsInZone(slot, zone)) === day);
    }
    const start = dateKey(partsInZone(poll.startUtc, zone));
    const end = dateKey(partsInZone(poll.endUtc, zone));
    return day >= start && day <= end;
  });
}

type HomeChip = {
  id: string;
  title: string;
  hours: string;
  color: string;
  startHour: number;
  endHour: number;
  ownerName: string;
  ownerPicture: string | null;
  ownerColor: string | null;
};

function homeOwner(poll: PollSummary): { name: string; picture: string | null; color: string | null } {
  return {
    name: poll.ownerName || "Owner",
    picture: poll.ownerPicture ?? null,
    color: poll.ownerColor ?? eventColor(poll),
  };
}

function homeChipsByDay(polls: PollSummary[], zone: string): Map<string, HomeChip[]> {
  const labels = new Map<string, HomeChip[]>();
  for (const poll of polls.filter(isUpcoming)) {
    const slots = poll.slots ?? [];
    if (poll.kind === "availability" && slots.length === 0) continue;
    const days = new Map<string, number[]>();
    if (slots.length) {
      for (const slot of slots) {
        const parts = partsInZone(slot, zone);
        const day = dateKey(parts);
        const hours = days.get(day) ?? [];
        hours.push(parts.hour);
        days.set(day, hours);
      }
    } else {
      let day = dateKey(partsInZone(poll.startUtc, zone));
      const end = dateKey(partsInZone(poll.endUtc, zone));
      for (let i = 0; i < 70 && day <= end; i++) {
        days.set(day, [partsInZone(poll.startUtc, zone).hour, partsInZone(poll.endUtc, zone).hour]);
        day = addDays(day, 1);
      }
    }
    const owner = homeOwner(poll);
    for (const [day, hours] of days) {
      const startHour = Math.min(...hours);
      const endHour = Math.max(...hours);
      const range =
        dayHourRange(slots, day, zone, poll.slotMinutes) ??
        `${formatHourShort(partsInZone(poll.startUtc, zone).hour, partsInZone(poll.startUtc, zone).minute)}–${formatHourShort(partsInZone(poll.endUtc, zone).hour, partsInZone(poll.endUtc, zone).minute)}`;
      const list = labels.get(day) ?? [];
      list.push({
        id: poll.id,
        title: poll.title,
        hours: range,
        color: eventColor(poll),
        startHour,
        endHour,
        ownerName: owner.name,
        ownerPicture: owner.picture,
        ownerColor: owner.color,
      });
      labels.set(day, list);
    }
  }
  return labels;
}

function layoutHomeChips(chips: HomeChip[]): { chip: HomeChip; col: number; cols: number }[] {
  const sorted = [...chips].sort((a, b) => a.startHour - b.startHour || a.endHour - b.endHour);
  const colEnds: number[] = [];
  const placed = sorted.map((chip) => {
    let col = colEnds.findIndex((end) => end < chip.startHour);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(chip.endHour);
    } else {
      colEnds[col] = chip.endHour;
    }
    return { chip, col };
  });
  const cols = Math.max(1, colEnds.length);
  return placed.map((item) => ({ ...item, cols }));
}

function HomeEventBlock(props: { chip: HomeChip; compact?: boolean }) {
  return (
    <Link
      to={`${BASE}/${props.chip.id}`}
      className={`ss-home-block${props.compact ? " is-compact" : ""}`}
      style={{ background: props.chip.color }}
      title={`${props.chip.title} ${props.chip.hours}`}
      onClick={(event) => event.stopPropagation()}
    >
      <Avatar
        person={{ name: props.chip.ownerName, picture: props.chip.ownerPicture, color: props.chip.ownerColor }}
        size={props.compact ? 16 : 22}
      />
      <span>
        <strong>{props.chip.title}</strong>
        <small>{props.chip.hours}</small>
      </span>
    </Link>
  );
}

function HomeHourGrid(props: {
  days: string[];
  chips: Map<string, HomeChip[]>;
  selected: string | null;
  zone: string;
  onSelect: (day: string) => void;
}) {
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const nowHour = partsInZone(new Date().toISOString(), props.zone).hour;
    const firstEvent = props.days
      .flatMap((day) => props.chips.get(day) ?? [])
      .reduce<number | null>((min, chip) => (min == null ? chip.startHour : Math.min(min, chip.startHour)), null);
    const hour = firstEvent == null ? nowHour : Math.min(nowHour, firstEvent);
    grid.scrollTop = Math.max(0, hour * 43);
  }, [props.chips, props.days, props.zone]);
  return (
    <div ref={gridRef} className={`ss-home-grid${props.days.length === 1 ? " is-day" : ""}`}>
      <div
        className="ss-home-grid-head"
        style={{ gridTemplateColumns: `3.4rem repeat(${props.days.length}, minmax(0, 1fr))` }}
      >
        <div />
        {props.days.map((day) => (
          <button
            key={day}
            type="button"
            className={`ss-home-grid-day${day === props.selected ? " is-cursor" : ""}`}
            onClick={() => props.onSelect(day)}
          >
            {WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]} {Number(day.slice(8))}
          </button>
        ))}
      </div>
      <div
        className="ss-home-grid-body"
        style={{ gridTemplateColumns: `3.4rem repeat(${props.days.length}, minmax(0, 1fr))` }}
      >
        <div className="ss-home-grid-hours">
          {hours.map((hour) => (
            <div key={hour} className="ss-home-grid-hour">
              {formatHour(hour, 0)}
            </div>
          ))}
        </div>
        {props.days.map((day) => {
          const laid = layoutHomeChips(props.chips.get(day) ?? []);
          return (
            <div key={day} className="ss-home-grid-col">
              {hours.map((hour) => (
                <div key={`${day}-${hour}`} className="ss-home-grid-cell" />
              ))}
              {laid.map(({ chip, col, cols }) => (
                <div
                  key={chip.id}
                  className="ss-home-grid-event"
                  style={{
                    top: `calc(${chip.startHour} * 2.7rem)`,
                    height: `calc(${chip.endHour - chip.startHour + 1} * 2.7rem)`,
                    width: `calc(${100 / cols}% - 0.2rem)`,
                    left: `calc(${(100 / cols) * col}% + 0.1rem)`,
                  }}
                >
                  <HomeEventBlock chip={chip} compact={props.days.length > 1} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HomeCalendar(props: {
  cursor: string;
  view: ViewMode;
  selected: string | null;
  polls: PollSummary[];
  zone: string;
  onCursor: (key: string) => void;
  onView: (mode: ViewMode) => void;
  onSelect: (day: string) => void;
}) {
  const chips = homeChipsByDay(props.polls, props.zone);
  const [year, month] = props.cursor.split("-").map(Number);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart(props.cursor), i));
  const selected = props.view === "day" ? props.cursor : props.selected;

  function shift(direction: number) {
    if (props.view === "month") props.onCursor(addMonths(props.cursor, direction));
    else if (props.view === "week") props.onCursor(addDays(props.cursor, direction * 7));
    else props.onCursor(addDays(props.cursor, direction));
  }

  return (
    <div className="ss-home-cal">
      <CalendarToolbar
        view={props.view}
        cursor={props.cursor}
        onView={props.onView}
        onShift={shift}
        onToday={() => props.onCursor(dateKey(partsInZone(new Date().toISOString(), props.zone)))}
      />
      {props.view === "month" ? (
        <div className="ss-month-grid">
          {WEEKDAYS.map((label) => (
            <span key={label} className="ss-month-dow">
              {label}
            </span>
          ))}
          {monthCells(year ?? 2026, month ?? 1).map((day, i) => {
            if (day == null) return <span key={`e-${i}`} />;
            const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
            const dayChips = chips.get(key) ?? [];
            return (
              <div
                key={key}
                className={`ss-month-day${dayChips.length ? " has-slots" : ""}${key === selected ? " is-cursor" : ""}`}
              >
                <button type="button" className="ss-month-day-num" onClick={() => props.onSelect(key)}>
                  {day}
                </button>
                {dayChips.slice(0, 3).map((chip) => (
                  <HomeEventBlock key={chip.id} chip={chip} compact />
                ))}
                {dayChips.length > 3 ? <small className="ss-hour-more">+{dayChips.length - 3}</small> : null}
              </div>
            );
          })}
        </div>
      ) : (
        <HomeHourGrid
          days={props.view === "day" ? [props.cursor] : weekDays}
          chips={chips}
          selected={selected}
          zone={props.zone}
          onSelect={props.onSelect}
        />
      )}
    </div>
  );
}

const CREATE_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function defaultCreateRange(): { start: string; end: string } {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { start: localInputValue(start), end: localInputValue(end) };
}

function parseHmLocal(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function rangeHourKeys(
  startLocal: string,
  endLocal: string,
  timezone: string,
  recurring: boolean,
  days: number[],
  freeFrom: string,
  dailyUntil: string,
): string[] | null {
  const startMs = zonedLocalToUtcMs(startLocal, timezone);
  const endMs = zonedLocalToUtcMs(endLocal, timezone);
  if (startMs == null || endMs == null || endMs <= startMs) return null;
  const startMin = parseHmLocal(freeFrom);
  const endMin = parseHmLocal(dailyUntil);
  if (recurring && (days.length === 0 || startMin == null || endMin == null || endMin <= startMin)) {
    return null;
  }
  const keys: string[] = [];
  for (let t = startMs; t < endMs; t += 60 * 60_000) {
    const parts = partsInZone(new Date(t).toISOString(), timezone);
    if (parts.minute !== 0) continue;
    if (recurring) {
      if (!days.includes(parts.weekday)) continue;
      const minutes = parts.hour * 60 + parts.minute;
      if (minutes < (startMin ?? 0) || minutes >= (endMin ?? 0)) continue;
    }
    keys.push(localHourKey(dateKey(parts), parts.hour));
    if (keys.length > 2000) break;
  }
  return keys;
}

function CreatePollModal(props: {
  zone: string;
  zones: string[];
  userColor: string;
  notice: string | null;
  busy: boolean;
  onClose: () => void;
  onCreate: (payload: {
    title: string;
    timezone: string;
    slots: string[];
    color: string;
    kind: PollKind;
  }) => void;
}) {
  const [title, setTitle] = useState("");
  const [color, setColor] = useState(props.userColor);
  const [kind, setKind] = useState<PollKind>("request");
  const [timezone, setTimezone] = useState(props.zone);
  const [view, setView] = useState<ViewMode>("week");
  const [cursor, setCursor] = useState(() => dateKey(partsInZone(new Date().toISOString(), props.zone)));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [createInterface, setCreateInterface] = useState<CreateInterface>("calendar");
  const [rangeEnabled, setRangeEnabled] = useState(false);
  const [range, setRange] = useState(defaultCreateRange);
  const [recurring, setRecurring] = useState(false);
  const [rangeDays, setRangeDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [freeFrom, setFreeFrom] = useState("09:00");
  const [dailyUntil, setDailyUntil] = useState("17:00");
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const selectedRef = useRef(selected);
  const paint = useRef<boolean | null>(null);
  selectedRef.current = selected;

  const rangeKeys = useMemo(() => {
    return (
      rangeHourKeys(range.start, range.end, timezone, recurring, rangeDays, freeFrom, dailyUntil) ?? []
    );
  }, [dailyUntil, freeFrom, range.end, range.start, rangeDays, recurring, timezone]);

  const applied = useMemo(() => {
    if (selected.size > 0 && !rangeEnabled) return new Set(selected);
    if (selected.size === 0 && !rangeEnabled && createInterface !== "hours") return new Set<string>();
    const next = new Set(selected);
    for (const key of rangeKeys) next.add(key);
    return next;
  }, [createInterface, rangeEnabled, rangeKeys, selected]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose();
    };
    const stop = () => {
      paint.current = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerup", stop);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerup", stop);
    };
  }, [props.onClose]);

  const grouped = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const key of applied) {
      const day = key.slice(0, 10);
      const hour = Number(key.slice(11, 13));
      const iso = hourSlotIso(day, hour, timezone);
      if (!iso) continue;
      const list = map.get(day) ?? [];
      list.push(iso);
      map.set(day, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  }, [applied, timezone]);

  const [year, month] = cursor.split("-").map(Number);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart(cursor), i));
  const visibleDays = view === "day" ? [cursor] : view === "week" ? weekDays : [];

  function paintHour(key: string, on: boolean) {
    setSelected((current) => {
      if (current.has(key) === on) return current;
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function onHourPointerDown(key: string, event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    const on = !selectedRef.current.has(key);
    paint.current = on;
    paintHour(key, on);
  }

  function onHourPointerEnter(key: string) {
    if (paint.current == null) return;
    if (selectedRef.current.has(key) === paint.current) return;
    paintHour(key, paint.current);
  }

  function shift(direction: number) {
    if (view === "month") setCursor(addMonths(cursor, direction));
    else if (view === "week") setCursor(addDays(cursor, direction * 7));
    else setCursor(addDays(cursor, direction));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hoursApply = rangeEnabled || (selected.size === 0 && createInterface === "hours");
    if (hoursApply && rangeHourKeys(range.start, range.end, timezone, recurring, rangeDays, freeFrom, dailyUntil) == null) {
      setLocalNotice("Check the range and recurring hours.");
      return;
    }
    const slots = [...applied]
      .map((key) => hourSlotIso(key.slice(0, 10), Number(key.slice(11, 13)), timezone))
      .filter((slot): slot is string => Boolean(slot))
      .sort();
    if (!title.trim()) {
      setLocalNotice("Enter a title.");
      return;
    }
    if (kind === "request" && slots.length === 0) {
      setLocalNotice("Select at least one hour.");
      return;
    }
    setLocalNotice(null);
    props.onCreate({ title: title.trim(), timezone, slots, color, kind });
  }

  return (
    <div className="ss-modal-backdrop" onClick={props.onClose}>
      <section
        className="ss-panel ss-modal ss-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ss-new-meeting"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ss-home-head">
          <h2 className="ss-h2" id="ss-new-meeting">
            Schedule Event
          </h2>
          <button type="button" className="btn btn-ghost" onClick={props.onClose}>
            Close
          </button>
        </div>
        <form className="ss-form" onSubmit={submit}>
          <div className="ss-views" role="group" aria-label="Create mode">
            <button
              type="button"
              className={kind === "request" ? "is-active" : undefined}
              onClick={() => setKind("request")}
            >
              Event
            </button>
            <button
              type="button"
              className={kind === "availability" ? "is-active" : undefined}
              onClick={() => setKind("availability")}
            >
              Availability
            </button>
          </div>
          <div className="ss-form-row">
            <div className="field">
              <label htmlFor="ss-title">Title</label>
              <input
                id="ss-title"
                name="title"
                required
                maxLength={120}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="ss-event-color">Color</label>
              <input
                id="ss-event-color"
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="ss-tz">Your time zone</label>
            <select id="ss-tz" value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {props.zones.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
          <div className="ss-views" role="group" aria-label="Create interface">
            <button
              type="button"
              className={createInterface === "calendar" ? "is-active" : undefined}
              onClick={() => setCreateInterface("calendar")}
            >
              Calendar
            </button>
            <button
              type="button"
              className={createInterface === "hours" ? "is-active" : undefined}
              onClick={() => setCreateInterface("hours")}
            >
              Hours
            </button>
          </div>
          {createInterface === "hours" ? (
            <>
              <label className="ss-check">
                <input
                  type="checkbox"
                  checked={rangeEnabled}
                  onChange={(event) => setRangeEnabled(event.target.checked)}
                />
                Enable this and select interface at the same time
              </label>
              <fieldset className="ss-range-fields">
                <div className="ss-form-row">
                  <div className="field">
                    <label htmlFor="ss-start">Starts</label>
                    <input
                      id="ss-start"
                      type="datetime-local"
                      value={range.start}
                      onChange={(event) => setRange((current) => ({ ...current, start: event.target.value }))}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ss-end">Ends</label>
                    <input
                      id="ss-end"
                      type="datetime-local"
                      value={range.end}
                      onChange={(event) => setRange((current) => ({ ...current, end: event.target.value }))}
                    />
                  </div>
                </div>
                <label className="ss-check">
                  <input
                    type="checkbox"
                    checked={recurring}
                    onChange={(event) => setRecurring(event.target.checked)}
                  />
                  Repeat on selected weekdays
                </label>
                <div className="ss-days">
                  {WEEKDAYS.map((label, i) => (
                    <label key={label} className="ss-day">
                      <input
                        type="checkbox"
                        checked={rangeDays.includes(i)}
                        onChange={(event) =>
                          setRangeDays((current) =>
                            event.target.checked ? [...current, i] : current.filter((day) => day !== i),
                          )
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <div className="ss-form-row">
                  <div className="field">
                    <label htmlFor="ss-recur-start">Free From</label>
                    <input
                      id="ss-recur-start"
                      type="time"
                      value={freeFrom}
                      onChange={(event) => setFreeFrom(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ss-recur-end">Daily until</label>
                    <input
                      id="ss-recur-end"
                      type="time"
                      value={dailyUntil}
                      onChange={(event) => setDailyUntil(event.target.value)}
                    />
                  </div>
                </div>
              </fieldset>
            </>
          ) : (
            <>
              <CalendarToolbar
                view={view}
                cursor={cursor}
                onView={setView}
                onShift={shift}
                onToday={() => setCursor(dateKey(partsInZone(new Date().toISOString(), timezone)))}
              />
              {view === "month" ? (
                <div className="ss-month">
                  <div className="ss-month-grid">
                    {WEEKDAYS.map((label) => (
                      <span key={label} className="ss-month-dow">
                        {label}
                      </span>
                    ))}
                    {monthCells(year ?? 2026, month ?? 1).map((day, i) => {
                      if (day == null) return <span key={`e-${i}`} />;
                      const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                      const slots = grouped.get(key) ?? [];
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`ss-month-day${slots.length ? " has-slots" : ""}${key === cursor ? " is-cursor" : ""}`}
                          onClick={() => {
                            setCursor(key);
                            setView("day");
                          }}
                        >
                          <span>{day}</span>
                          {slots.length ? (
                            <small className="ss-hour-chip" style={{ background: color }}>
                              {dayHourRange(slots, key, timezone, 60)}
                            </small>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="ss-grid-wrap ss-create-grid">
                  <div
                    className="ss-grid"
                    style={{
                      gridTemplateColumns: `3.6rem repeat(${visibleDays.length}, minmax(${view === "week" ? "3rem" : "0"}, 1fr))`,
                    }}
                  >
                    <div />
                    {visibleDays.map((day) => (
                      <div key={day} className="ss-grid-day">
                        {WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]} {Number(day.slice(8))}
                      </div>
                    ))}
                    {CREATE_HOURS.map((hour) => (
                      <CreateHourRow
                        key={hour}
                        hour={hour}
                        days={visibleDays}
                        selected={applied}
                        color={color}
                        compact={view === "week"}
                        onPointerDown={onHourPointerDown}
                        onPointerEnter={onHourPointerEnter}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          <p className="ss-lead">
            {applied.size} {applied.size === 1 ? "hour" : "hours"} selected.
            {createInterface === "calendar"
              ? kind === "availability"
                ? " Click or drag the hours you can make."
                : " Click or drag hour blocks."
              : ""}
          </p>
          {localNotice || props.notice ? <p className="ss-note">{localNotice ?? props.notice}</p> : null}
          <button className="btn btn-primary" type="submit" disabled={props.busy}>
            {kind === "availability" ? "Create Availability" : "Create Event"}
          </button>
        </form>
      </section>
    </div>
  );
}

function CreateHourRow(props: {
  hour: number;
  days: string[];
  selected: Set<string>;
  color: string;
  compact: boolean;
  onPointerDown: (key: string, event: PointerEvent<HTMLButtonElement>) => void;
  onPointerEnter: (key: string) => void;
}) {
  const label = props.compact ? formatHourShort(props.hour, 0) : formatHour(props.hour, 0);
  return (
    <>
      <div className="ss-grid-hour">{formatHour(props.hour, 0)}</div>
      {props.days.map((day) => {
        const key = localHourKey(day, props.hour);
        const on = props.selected.has(key);
        return (
          <button
            key={key}
            type="button"
            className={`ss-slot${on ? " is-mine" : ""}`}
            style={{ ["--slot" as string]: props.color, ["--heat" as string]: on ? "1" : "0" }}
            aria-pressed={on}
            aria-label={`${day} ${String(props.hour).padStart(2, "0")}:00`}
            onPointerDown={(event) => props.onPointerDown(key, event)}
            onPointerEnter={() => props.onPointerEnter(key)}
          >
            <span className="ss-slot-label">{label}</span>
          </button>
        );
      })}
    </>
  );
}

function PollScreen(props: {
  detail: PollDetail;
  user: SchedulerUser;
  actingAs: string;
  zone: string;
  zones: string[];
  view: ViewMode;
  cursor: string;
  mine: Set<string>;
  grouped: Map<string, string[]>;
  topSlots: { slot: string; count: number }[];
  maxCount: number;
  notice: string | null;
  onZone: (zone: string) => void;
  onView: (view: ViewMode) => void;
  onCursor: (key: string) => void;
  onSlotPointerDown: (slot: string, event: PointerEvent<HTMLButtonElement>) => void;
  onSlotPointerEnter: (slot: string) => void;
  onActor: (id: string) => void;
  onAddGuest: (name: string, color: string) => Promise<void>;
  onRemoveGuest: (id: string) => Promise<void>;
  onClear: () => void;
  onDelete: () => void;
}) {
  const { detail, zone, zones, view, cursor, mine, grouped, topSlots, maxCount, notice } = props;
  const [guestName, setGuestName] = useState("");
  const actor = detail.people.find((person) => person.id === props.actingAs) ?? props.user;
  const share = `${window.location.origin}${BASE}/${detail.poll.id}`;
  const cursorParts = cursor.split("-").map(Number);
  const year = cursorParts[0] ?? 2026;
  const month = cursorParts[1] ?? 1;
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart(cursor), i));
  const visibleDays = view === "day" ? [cursor] : view === "week" ? weekDays : [];
  const [copied, setCopied] = useState<string | null>(null);

  const paintOpen = detail.poll.kind === "availability";
  const eventTint = eventColor(detail.poll);

  const hours = useMemo(() => {
    const set = new Set<string>();
    if (paintOpen) {
      for (const hour of CREATE_HOURS) set.add(`${String(hour).padStart(2, "0")}:00`);
    }
    for (const day of visibleDays) {
      for (const slot of grouped.get(day) ?? []) {
        const parts = partsInZone(slot, zone);
        set.add(`${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`);
      }
    }
    return [...set].sort();
  }, [grouped, paintOpen, visibleDays, zone]);

  const gridSlots = useMemo(() => {
    if (view === "month") {
      const prefix = `${year}-${String(month).padStart(2, "0")}`;
      return detail.slots.filter((slot) => dateKey(partsInZone(slot, zone)).startsWith(prefix));
    }
    return visibleDays.flatMap((day) => grouped.get(day) ?? []);
  }, [detail.slots, grouped, month, view, visibleDays, year, zone]);

  function slotAt(day: string, hm: string): string | undefined {
    const existing = (grouped.get(day) ?? []).find((slot) => {
      const parts = partsInZone(slot, zone);
      return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}` === hm;
    });
    if (existing) return existing;
    if (!paintOpen || !hm.endsWith(":00")) return undefined;
    return hourSlotIso(day, Number(hm.slice(0, 2)), zone) ?? undefined;
  }

  function shift(direction: number) {
    if (view === "month") props.onCursor(addMonths(cursor, direction));
    else if (view === "week") props.onCursor(addDays(cursor, direction * 7));
    else props.onCursor(addDays(cursor, direction));
  }

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(label);
  }

  const discordBlock = topSlots
    .map(
      (row, i) =>
        `${i + 1}. ${discordStamp(row.slot, "F")} (${discordStamp(row.slot, "R")}) — ${row.count} yes`,
    )
    .join("\n");

  return (
    <>
      <section className="ss-panel">
        <div className="ss-poll-head">
          <div>
            <p className="eyebrow">{paintOpen ? "// AVAILABILITY" : "// MEETING"}</p>
            <h1 className="section-title">
              <i className="ss-poll-swatch" style={{ background: eventTint }} />
              {detail.poll.title}
            </h1>
            <p className="ss-lead">
              Window {formatSlot(detail.poll.startUtc, zone)} – {formatSlot(detail.poll.endUtc, zone)}.
              Click or drag the hours {actor.name} can make. Times are shown in {zone}.
            </p>
          </div>
          <div className="ss-poll-tools">
            <div className="field">
              <label htmlFor="ss-view-tz">Viewing in</label>
              <select id="ss-view-tz" value={zone} onChange={(event) => props.onZone(event.target.value)}>
                {zones.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="btn btn-ghost" onClick={() => void copyText("link", share)}>
              Copy link
            </button>
            <button type="button" className="btn btn-ghost" onClick={props.onClear}>
              Clear
            </button>
            <button type="button" className="btn btn-ghost" onClick={props.onDelete}>
              Delete
            </button>
          </div>
        </div>

        <div className="ss-people">
          {detail.people.map((person) => (
            <button
              key={person.id}
              type="button"
              className={`ss-person${person.id === props.actingAs ? " is-active" : ""}`}
              onClick={() => props.onActor(person.id)}
            >
              <Avatar person={person} size={22} />
              <span>{person.name}</span>
              {person.pretend ? <small>pretend</small> : null}
            </button>
          ))}
        </div>
        <form
          className="ss-guest-form"
          onSubmit={(event) => {
            event.preventDefault();
            const name = guestName.trim();
            if (!name) return;
            const color = GUEST_COLORS[detail.people.length % GUEST_COLORS.length] ?? DEFAULT_COLOR;
            void props.onAddGuest(name, color).then(() => setGuestName(""));
          }}
        >
          <input
            value={guestName}
            onChange={(event) => setGuestName(event.target.value)}
            maxLength={80}
            placeholder="Pretend user name"
            aria-label="Pretend user name"
          />
          <button className="btn btn-ghost" type="submit">
            Add pretend user
          </button>
          {detail.people
            .filter((person) => person.pretend)
            .map((person) => (
              <button
                key={`rm-${person.id}`}
                type="button"
                className="btn btn-ghost"
                onClick={() => void props.onRemoveGuest(person.id)}
              >
                Remove {person.name}
              </button>
            ))}
        </form>

        <div className="ss-cal-layout">
          <CalendarControl
            cursor={cursor}
            grouped={grouped}
            mine={mine}
            onCursor={props.onCursor}
            onView={props.onView}
          />
          <div className="ss-cal-main">
            <CalendarToolbar
              view={view}
              cursor={cursor}
              onView={props.onView}
              onShift={shift}
              onToday={() => props.onCursor(dateKey(partsInZone(new Date().toISOString(), zone)))}
            />

            {view === "month" ? (
              <MonthGrid
                year={year}
                month={month}
                cursor={cursor}
                grouped={grouped}
                mine={mine}
                counts={detail.counts}
                maxCount={maxCount}
                zone={zone}
                slotMinutes={detail.poll.slotMinutes}
                color={eventTint}
                openDays={paintOpen}
                onPick={(key) => {
                  props.onCursor(key);
                  props.onView("day");
                }}
              />
            ) : (
              <div className="ss-grid-wrap">
                <div
                  className="ss-grid"
                  style={{
                    gridTemplateColumns: `3.6rem repeat(${visibleDays.length}, minmax(${view === "week" ? "3rem" : "0"}, 1fr))`,
                  }}
                >
                  <div />
                  {visibleDays.map((day) => (
                    <div key={day} className="ss-grid-day">
                      {WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]} {Number(day.slice(8))}
                    </div>
                  ))}
                  {hours.map((hm) => (
                    <HourRow
                      key={hm}
                      hm={hm}
                      days={visibleDays}
                      slotAt={slotAt}
                      mine={mine}
                      counts={detail.counts}
                      maxCount={maxCount}
                      color={eventTint}
                      compact={view === "week"}
                      onSlotPointerDown={props.onSlotPointerDown}
                      onSlotPointerEnter={props.onSlotPointerEnter}
                    />
                  ))}
                </div>
                {hours.length === 0 ? <p className="ss-note">No blocks fall on these days in {zone}.</p> : null}
              </div>
            )}
          </div>
        </div>
        {notice ? <p className="ss-note">{notice}</p> : null}
        {copied ? <p className="ss-note">Copied {copied}.</p> : null}
      </section>

      <section className="ss-panel">
        <h2 className="ss-h2">Most yeses</h2>
        {topSlots.length === 0 ? (
          <p className="ss-lead">No availability marked yet.</p>
        ) : (
          <>
            <ol className="ss-top">
              {topSlots.map((row) => (
                <li key={row.slot}>
                  <span>
                    {formatSlot(row.slot, zone)}
                    <small className="ss-discord">{discordStamp(row.slot)}</small>
                  </span>
                  <span className="ss-top-actions">
                    <strong>
                      {row.count} {row.count === 1 ? "yes" : "yeses"}
                    </strong>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void copyText("Discord time", discordStamp(row.slot))}
                    >
                      Discord
                    </button>
                    <a
                      className="btn btn-ghost"
                      href={googleCalendarUrl(detail.poll.title, row.slot, detail.poll.slotMinutes)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Calendar
                    </a>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() =>
                        downloadIcs(
                          "pick-a-time.ics",
                          buildIcs(detail.poll.title, row.slot, detail.poll.slotMinutes),
                        )
                      }
                    >
                      Alert
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void copyText("Discord times", discordBlock)}
            >
              Copy Discord times
            </button>
          </>
        )}
      </section>

      <section className="ss-panel">
        <h2 className="ss-h2">Availability</h2>
        <p className="ss-lead">Hourly grid in {zone}. Columns are time slots; rows are people.</p>
        <VoteGrid detail={detail} slots={gridSlots} zone={zone} mine={mine} maxCount={maxCount} />
      </section>
    </>
  );
}

function CalendarControl(props: {
  cursor: string;
  grouped: Map<string, string[]>;
  mine: Set<string>;
  onCursor: (key: string) => void;
  onView: (view: ViewMode) => void;
}) {
  const [year, month] = props.cursor.split("-").map(Number);
  return (
    <aside className="ss-cal-control">
      <div className="field">
        <label htmlFor="ss-jump">Calendar</label>
        <input
          id="ss-jump"
          type="date"
          value={props.cursor}
          onChange={(event) => {
            if (event.target.value) props.onCursor(event.target.value);
          }}
        />
      </div>
      <div className="ss-mini-nav">
        <button type="button" className="btn btn-ghost" onClick={() => props.onCursor(addMonths(props.cursor, -1))}>
          ‹
        </button>
        <strong>{monthTitle(props.cursor)}</strong>
        <button type="button" className="btn btn-ghost" onClick={() => props.onCursor(addMonths(props.cursor, 1))}>
          ›
        </button>
      </div>
      <div className="ss-month-grid ss-mini-grid">
        {WEEKDAYS.map((label) => (
          <span key={label} className="ss-month-dow">
            {label}
          </span>
        ))}
        {monthCells(year ?? 2026, month ?? 1).map((day, i) => {
          if (day == null) return <span key={`e-${i}`} />;
          const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const slots = props.grouped.get(key) ?? [];
          return (
            <button
              key={key}
              type="button"
              className={`ss-mini-day${slots.length ? " has-slots" : ""}${key === props.cursor ? " is-cursor" : ""}`}
              onClick={() => {
                props.onCursor(key);
                props.onView("day");
              }}
            >
              {day}
            </button>
          );
        })}
      </div>
    </aside>
  );
}

function MonthGrid(props: {
  year: number;
  month: number;
  cursor: string;
  grouped: Map<string, string[]>;
  mine: Set<string>;
  counts: Record<string, number>;
  maxCount: number;
  zone: string;
  slotMinutes: number;
  color: string;
  openDays?: boolean;
  onPick: (key: string) => void;
}) {
  return (
    <div className="ss-month">
      <div className="ss-month-grid">
        {WEEKDAYS.map((label) => (
          <span key={label} className="ss-month-dow">
            {label}
          </span>
        ))}
        {monthCells(props.year, props.month).map((day, i) => {
          if (day == null) return <span key={`e-${i}`} />;
          const key = `${props.year}-${String(props.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const slots = props.grouped.get(key) ?? [];
          const heat = slots.reduce((sum, slot) => sum + (props.counts[slot] ?? 0), 0);
          return (
            <button
              key={key}
              type="button"
              className={`ss-month-day${slots.length ? " has-slots" : ""}${key === props.cursor ? " is-cursor" : ""}`}
              disabled={!slots.length && !props.openDays}
              onClick={() => props.onPick(key)}
              style={{
                ["--heat" as string]: String(
                  props.maxCount ? Math.min(1, heat / (props.maxCount * Math.max(slots.length, 1))) : 0,
                ),
              }}
            >
              <span>{day}</span>
              {slots.length ? (
                <small className="ss-hour-chip" style={{ background: props.color }}>
                  {dayHourRange(slots, key, props.zone, props.slotMinutes)}
                </small>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function VoteGrid({
  detail,
  slots,
  zone,
  mine,
  maxCount,
}: {
  detail: PollDetail;
  slots: string[];
  zone: string;
  mine: Set<string>;
  maxCount: number;
}) {
  const voteSet = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const vote of detail.votes) {
      const set = map.get(vote.userId) ?? new Set<string>();
      set.add(vote.startUtc);
      map.set(vote.userId, set);
    }
    return map;
  }, [detail.votes]);

  const people: Person[] = detail.people.length
    ? detail.people
    : [];

  if (slots.length === 0) return <p className="ss-note">No hourly slots in this view.</p>;

  return (
    <div className="ss-vote-wrap">
      <table className="ss-vote">
        <thead>
          <tr>
            <th className="ss-vote-who">Vote summary</th>
            {slots.map((slot) => {
              const parts = partsInZone(slot, zone);
              const count = detail.counts[slot] ?? 0;
              return (
                <th key={slot}>
                  <span className="ss-vote-dow">{WEEKDAYS[parts.weekday]}</span>
                  <span className="ss-vote-date">
                    {parts.month}/{parts.day}
                  </span>
                  <span className="ss-vote-hour">{formatHour(parts.hour, parts.minute)}</span>
                  <span
                    className="ss-vote-count"
                    style={{ ["--heat" as string]: String(maxCount ? count / maxCount : 0) }}
                  >
                    {count}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <th className="ss-vote-who">
                <Avatar person={person} size={24} />
                <span>{person.name}</span>
              </th>
              {slots.map((slot) => {
                const yes = voteSet.get(person.id)?.has(slot) ?? false;
                return (
                  <td
                    key={slot}
                    className={yes ? "is-yes" : undefined}
                    style={yes ? { color: person.color || DEFAULT_COLOR } : undefined}
                  >
                    {yes ? "✓" : ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ss-lead">Time marked: {mine.size}</p>
    </div>
  );
}

function HourRow(props: {
  hm: string;
  days: string[];
  slotAt: (day: string, hm: string) => string | undefined;
  mine: Set<string>;
  counts: Record<string, number>;
  maxCount: number;
  color: string;
  compact: boolean;
  onSlotPointerDown: (slot: string, event: PointerEvent<HTMLButtonElement>) => void;
  onSlotPointerEnter: (slot: string) => void;
}) {
  const [hour, minute] = props.hm.split(":").map(Number);
  const label = props.compact
    ? formatHourShort(hour ?? 0, minute ?? 0)
    : formatHour(hour ?? 0, minute ?? 0);
  return (
    <>
      <div className="ss-grid-hour">{formatHour(hour ?? 0, minute ?? 0)}</div>
      {props.days.map((day) => {
        const slot = props.slotAt(day, props.hm);
        if (!slot) return <div key={day} className="ss-slot is-empty" />;
        const count = props.counts[slot] ?? 0;
        return (
          <button
            key={day}
            type="button"
            className={`ss-slot${props.mine.has(slot) ? " is-mine" : ""}`}
            style={{
              ["--heat" as string]: String(props.maxCount ? count / props.maxCount : 0),
              ["--slot" as string]: props.color,
            }}
            aria-label={`${day} ${props.hm}`}
            aria-pressed={props.mine.has(slot)}
            onPointerDown={(event) => props.onSlotPointerDown(slot, event)}
            onPointerEnter={() => props.onSlotPointerEnter(slot)}
          >
            <span className="ss-slot-label">{label}</span>
            {count > 0 ? <span className="ss-slot-count">{count}</span> : null}
          </button>
        );
      })}
    </>
  );
}
