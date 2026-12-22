import { json } from "./http";
import {
  currentUser,
  finishGoogleLogin,
  googleConfigured,
  logout,
  startGoogleLogin,
  startLocalLogin,
} from "./scheduler-auth";
import {
  clearPollVotes,
  deletePoll,
  getPoll,
  insertPoll,
  insertPretendGuest,
  insertSlots,
  isPollGuest,
  listAllPolls,
  listAllSlots,
  listPeople,
  listSlots,
  listUserVotes,
  listVotes,
  parseRecur,
  removePretendGuest,
  replaceVotes,
  updatePollWindow,
  updateProfile,
  type PollRow,
} from "./scheduler-db";
import {
  isTimeZone,
  partsInZone,
} from "./scheduler-time";

const MAX_JSON = 80_000;
const MAX_TITLE = 120;
const MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000;
const POLL_ID_RE = /^[a-zA-Z0-9_-]{8,40}$/;

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function readJson(request: Request): Promise<unknown | Response> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return json({ ok: false, error: "unsupported_media_type" }, 415);
  }
  const text = await request.text();
  if (text.length > MAX_JSON) return json({ ok: false, error: "too_large" }, 413);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
}

function originOk(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function publicPoll(poll: PollRow) {
  return {
    id: poll.id,
    title: poll.title,
    startUtc: poll.start_utc,
    endUtc: poll.end_utc,
    slotMinutes: poll.slot_minutes,
    timezone: poll.timezone,
    recur: parseRecur(poll.recur_json),
    createdAt: poll.created_at,
    ownerId: poll.owner_id,
    color: poll.color,
    kind: poll.kind === "availability" ? "availability" : "request",
  };
}

function parseHourSlots(
  value: unknown,
  timeZone: string,
  options?: { allowEmpty?: boolean; anyMinute?: boolean },
): string[] | null {
  if (!Array.isArray(value) || value.length > 2000) return null;
  if (value.length === 0) return options?.allowEmpty ? [] : null;
  const slots: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") return null;
    const ms = Date.parse(item);
    if (!Number.isFinite(ms)) return null;
    const date = new Date(ms);
    if (date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0) return null;
    if (!options?.anyMinute && partsInZone(ms, timeZone).minute !== 0) return null;
    const iso = date.toISOString();
    if (seen.has(iso)) continue;
    seen.add(iso);
    slots.push(iso);
  }
  slots.sort();
  if (slots.length === 0) return options?.allowEmpty ? [] : null;
  const startMs = Date.parse(slots[0] ?? "");
  const endMs = Date.parse(slots[slots.length - 1] ?? "") + 60 * 60_000;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs - startMs > MAX_RANGE_MS) return null;
  return slots;
}

function defaultAvailabilityWindow(): { start: string; end: string } {
  const start = new Date();
  start.setUTCMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 14 * 24 * 60 * 60_000);
  return { start: start.toISOString(), end: end.toISOString() };
}

const API_PREFIXES = ["/api/pick-a-time", "/api/stellar-scheduler"];

function apiPath(pathname: string): string | null {
  for (const prefix of API_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return `/api/pick-a-time${pathname.slice(prefix.length)}`;
    }
  }
  return null;
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_PICTURE = 90_000;

export async function handleSchedulerApi(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const path = apiPath(url.pathname);
  if (!path) return null;

  if (path === "/api/pick-a-time/auth/google" && request.method === "GET") {
    return startGoogleLogin(request, env, url);
  }
  if (path === "/api/pick-a-time/auth/callback" && request.method === "GET") {
    return finishGoogleLogin(request, env, url);
  }
  if (path === "/api/pick-a-time/auth/local" && request.method === "GET") {
    return startLocalLogin(request, env, url);
  }
  if (path === "/api/pick-a-time/auth/logout" && request.method === "POST") {
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    return logout(request, env.DB);
  }

  if (path === "/api/pick-a-time/me" && request.method === "GET") {
    const user = await currentUser(request, env.DB);
    return json({
      ok: true,
      googleConfigured: googleConfigured(env),
      user,
    });
  }

  if (path === "/api/pick-a-time/me" && request.method === "PATCH") {
    const user = await currentUser(request, env.DB);
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const patch: {
      name?: string;
      color?: string | null;
      picture?: string | null;
      pictureCustom?: boolean;
    } = {};
    if (record.name !== undefined) {
      const name = asString(record.name);
      if (!name || name.length > 80) return json({ ok: false, error: "invalid_name" }, 400);
      patch.name = name;
    }
    if (record.color !== undefined) {
      const color = asString(record.color);
      if (color && !COLOR_RE.test(color)) return json({ ok: false, error: "invalid_color" }, 400);
      patch.color = color || null;
    }
    if (record.picture !== undefined) {
      if (record.picture === null || record.picture === "") {
        patch.picture = null;
        patch.pictureCustom = false;
      } else {
        const picture = asString(record.picture);
        const okUrl = /^https:\/\/[^\s]+$/.test(picture) && picture.length < 500;
        const okData =
          /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(picture) &&
          picture.length <= MAX_PICTURE;
        if (!okUrl && !okData) return json({ ok: false, error: "invalid_picture" }, 400);
        patch.picture = picture;
        patch.pictureCustom = true;
      }
    }
    await updateProfile(env.DB, user.id, patch);
    const next = await currentUser(request, env.DB);
    return json({ ok: true, user: next });
  }

  const user = await currentUser(request, env.DB);

  if (path === "/api/pick-a-time/polls" && request.method === "GET") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    const polls = await listAllPolls(env.DB);
    const slots = await listAllSlots(env.DB);
    const byPoll = new Map<string, string[]>();
    for (const slot of slots) {
      const list = byPoll.get(slot.poll_id) ?? [];
      list.push(slot.start_utc);
      byPoll.set(slot.poll_id, list);
    }
    return json({
      ok: true,
      polls: polls.map((poll) => ({
        ...publicPoll(poll),
        slots: byPoll.get(poll.id) ?? [],
        ownerName: poll.owner_name ?? "",
        ownerPicture: poll.owner_picture ?? null,
        ownerColor: poll.owner_color ?? null,
      })),
    });
  }

  if (path === "/api/pick-a-time/polls" && request.method === "POST") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const title = asString(record.title);
    const timezone = asString(record.timezone);
    const kind = record.kind === "availability" ? "availability" : "request";
    const color = asString(record.color) || user.color || "#ffb547";
    const slots = parseHourSlots(record.slots ?? [], timezone, {
      allowEmpty: kind === "availability",
      anyMinute: kind === "availability",
    });

    if (!title || title.length > MAX_TITLE) return json({ ok: false, error: "invalid_title" }, 400);
    if (!isTimeZone(timezone)) return json({ ok: false, error: "invalid_timezone" }, 400);
    if (!COLOR_RE.test(color)) return json({ ok: false, error: "invalid_color" }, 400);
    if (!slots) return json({ ok: false, error: "invalid_slots" }, 400);

    const fallback = defaultAvailabilityWindow();
    const startMs = slots.length ? Date.parse(slots[0] ?? "") : Date.parse(fallback.start);
    const endMs = slots.length
      ? Date.parse(slots[slots.length - 1] ?? "") + 60 * 60_000
      : Date.parse(fallback.end);
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    await insertPoll(
      env.DB,
      {
        id,
        owner_id: user.id,
        title,
        start_utc: new Date(startMs).toISOString(),
        end_utc: new Date(endMs).toISOString(),
        slot_minutes: 60,
        timezone,
        recur_json: null,
        created_at: new Date().toISOString(),
        color,
        kind,
      },
      slots,
    );
    if (kind === "availability" && slots.length) {
      await replaceVotes(env.DB, id, user.id, slots);
    }
    return json({ ok: true, id });
  }

  const pollMatch =
    /^\/api\/pick-a-time\/polls\/([^/]+)(?:\/(votes|guests|clear)(?:\/([^/]+))?)?$/.exec(path);
  if (!pollMatch) return json({ ok: false, error: "not_found" }, 404);

  const pollId = decodeURIComponent(pollMatch[1] ?? "");
  const action = pollMatch[2] ?? "";
  const guestId = pollMatch[3] ? decodeURIComponent(pollMatch[3]) : "";
  if (!POLL_ID_RE.test(pollId)) return json({ ok: false, error: "not_found" }, 404);

  const poll = await getPoll(env.DB, pollId);
  if (!poll) return json({ ok: false, error: "not_found" }, 404);

  if (!action && request.method === "GET") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    const slots = await listSlots(env.DB, pollId);
    const votes = await listVotes(env.DB, pollId);
    const counts: Record<string, number> = {};
    for (const slot of slots) counts[slot] = 0;
    for (const vote of votes) {
      counts[vote.start_utc] = (counts[vote.start_utc] ?? 0) + 1;
    }

    const people = user ? await listPeople(env.DB, pollId, user.id) : [];
    const mine = user ? await listUserVotes(env.DB, pollId, user.id) : [];
    const isOwner = Boolean(user && user.id === poll.owner_id);

    return json({
      ok: true,
      poll: publicPoll(poll),
      slots,
      counts,
      mine,
      people: people.map((person) => ({
        id: person.id,
        name: person.name,
        picture: person.picture,
        color: person.color,
        pretend: Boolean(person.pretend),
      })),
      votes: votes.map((vote) => ({ userId: vote.user_id, startUtc: vote.start_utc })),
      isOwner,
      signedIn: Boolean(user),
    });
  }

  if (!action && request.method === "DELETE") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    await deletePoll(env.DB, pollId);
    return json({ ok: true });
  }

  if (action === "clear" && request.method === "POST") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    await clearPollVotes(env.DB, pollId);
    return json({ ok: true });
  }

  if (action === "guests" && !guestId && request.method === "POST") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const name = asString(record.name);
    const color = asString(record.color) || "#7cc4ff";
    if (!name || name.length > 80) return json({ ok: false, error: "invalid_name" }, 400);
    if (!COLOR_RE.test(color)) return json({ ok: false, error: "invalid_color" }, 400);
    const id = `pretend-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await insertPretendGuest(env.DB, pollId, { id, name, color });
    return json({ ok: true, id });
  }

  if (action === "guests" && guestId && request.method === "DELETE") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    if (!(await isPollGuest(env.DB, pollId, guestId))) {
      return json({ ok: false, error: "not_found" }, 404);
    }
    await removePretendGuest(env.DB, pollId, guestId);
    return json({ ok: true });
  }

  if (action === "votes" && request.method === "PUT") {
    if (!user) return json({ ok: false, error: "unauthorized" }, 401);
    if (!originOk(request)) return json({ ok: false, error: "forbidden" }, 403);
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const raw = record.slots;
    if (!Array.isArray(raw) || raw.length > 2000) {
      return json({ ok: false, error: "invalid_slots" }, 400);
    }
    let voterId = user.id;
    if (typeof record.userId === "string" && record.userId !== user.id) {
      if (!(await isPollGuest(env.DB, pollId, record.userId))) {
        return json({ ok: false, error: "forbidden" }, 403);
      }
      voterId = record.userId;
    }
    const availability = poll.kind === "availability";
    const parsed = availability
      ? parseHourSlots(raw, poll.timezone, { allowEmpty: true, anyMinute: true })
      : null;
    if (availability && !parsed) return json({ ok: false, error: "invalid_slots" }, 400);
    const allowed = availability ? null : new Set(await listSlots(env.DB, pollId));
    const chosen: string[] = [];
    if (availability && parsed) {
      chosen.push(...parsed);
    } else {
      for (const value of raw) {
        if (typeof value !== "string" || !allowed?.has(value)) {
          return json({ ok: false, error: "invalid_slots" }, 400);
        }
        if (!chosen.includes(value)) chosen.push(value);
      }
    }
    if (availability && chosen.length) {
      const existing = await listSlots(env.DB, pollId);
      const merged = [...new Set([...existing, ...chosen])].sort();
      const startMs = Date.parse(merged[0] ?? "");
      const endMs = Date.parse(merged[merged.length - 1] ?? "") + 60 * 60_000;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs - startMs > MAX_RANGE_MS) {
        return json({ ok: false, error: "invalid_slots" }, 400);
      }
      await insertSlots(env.DB, pollId, chosen);
      await updatePollWindow(
        env.DB,
        pollId,
        new Date(startMs).toISOString(),
        new Date(endMs).toISOString(),
      );
    }
    await replaceVotes(env.DB, pollId, voterId, chosen);
    return json({ ok: true, mine: chosen });
  }

  return json({ ok: false, error: "not_found" }, 404);
}
