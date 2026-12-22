export interface SchedulerUser {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  color: string | null;
}

export interface RecurRule {
  days: number[];
  startMin: number;
  endMin: number;
}

export type PollKind = "request" | "availability";

export interface PollSummary {
  id: string;
  title: string;
  startUtc: string;
  endUtc: string;
  slotMinutes: number;
  timezone: string;
  recur: RecurRule | null;
  createdAt: string;
  ownerId: string;
  color: string | null;
  kind: PollKind;
  slots?: string[];
  ownerName?: string;
  ownerPicture?: string | null;
  ownerColor?: string | null;
}

export interface Person {
  id: string;
  name: string;
  picture: string | null;
  color: string | null;
  pretend?: boolean;
}

export interface PollDetail {
  poll: PollSummary;
  slots: string[];
  counts: Record<string, number>;
  mine: string[];
  people: Person[];
  votes: { userId: string; startUtc: string }[];
  isOwner: boolean;
  signedIn: boolean;
}

const API = "/api/pick-a-time";

async function parse<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export async function fetchMe(): Promise<{
  googleConfigured: boolean;
  user: SchedulerUser | null;
}> {
  const res = await fetch(`${API}/me`);
  const body = await parse<{ googleConfigured?: boolean; user?: SchedulerUser | null }>(res);
  return {
    googleConfigured: Boolean(body.googleConfigured),
    user: body.user ?? null,
  };
}

export async function saveProfile(patch: {
  name?: string;
  color?: string;
  picture?: string | null;
}): Promise<SchedulerUser | null> {
  const res = await fetch(`${API}/me`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  const body = await parse<{ user?: SchedulerUser | null }>(res);
  return body.user ?? null;
}

export async function fetchPolls(): Promise<PollSummary[]> {
  const res = await fetch(`${API}/polls`);
  if (!res.ok) return [];
  const body = await parse<{ polls?: PollSummary[] }>(res);
  return (body.polls ?? []).map(normalizePoll);
}

function normalizePoll(poll: PollSummary): PollSummary {
  return {
    ...poll,
    color: poll.color ?? null,
    kind: poll.kind === "availability" ? "availability" : "request",
    ownerName: poll.ownerName ?? "",
    ownerPicture: poll.ownerPicture ?? null,
    ownerColor: poll.ownerColor ?? null,
  };
}

export async function createPoll(payload: {
  title: string;
  timezone: string;
  slots: string[];
  color: string;
  kind: PollKind;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const res = await fetch(`${API}/polls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await parse<{ ok?: boolean; id?: string; error?: string }>(res);
  if (!res.ok || !body.id) return { ok: false, error: body.error ?? "save_failed" };
  return { ok: true, id: body.id };
}

export async function fetchPoll(id: string): Promise<PollDetail | "unauthorized" | "missing"> {
  const res = await fetch(`${API}/polls/${id}`);
  if (res.status === 401) return "unauthorized";
  if (res.status === 404) return "missing";
  if (!res.ok) return "missing";
  const detail = await parse<PollDetail>(res);
  return { ...detail, poll: normalizePoll(detail.poll) };
}

export async function saveVotes(id: string, slots: string[], userId?: string): Promise<boolean> {
  const res = await fetch(`${API}/polls/${id}/votes`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(userId ? { slots, userId } : { slots }),
  });
  return res.ok;
}

export async function deletePoll(id: string): Promise<boolean> {
  const res = await fetch(`${API}/polls/${id}`, { method: "DELETE" });
  return res.ok;
}

export async function clearPoll(id: string): Promise<boolean> {
  const res = await fetch(`${API}/polls/${id}/clear`, { method: "POST" });
  return res.ok;
}

export async function addPretendUser(
  pollId: string,
  payload: { name: string; color: string },
): Promise<boolean> {
  const res = await fetch(`${API}/polls/${pollId}/guests`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

export async function removePretendUser(pollId: string, userId: string): Promise<boolean> {
  const res = await fetch(`${API}/polls/${pollId}/guests/${userId}`, { method: "DELETE" });
  return res.ok;
}

export async function logout(): Promise<void> {
  await fetch(`${API}/auth/logout`, { method: "POST" });
}

export function loginHref(next: string): string {
  return `${API}/auth/google?next=${encodeURIComponent(next)}`;
}

export function localLoginHref(next: string): string {
  return `${API}/auth/local?next=${encodeURIComponent(next)}`;
}
