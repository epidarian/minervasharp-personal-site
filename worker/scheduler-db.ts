import type { RecurRule } from "./scheduler-time";

export interface PollRow {
  id: string;
  owner_id: string;
  title: string;
  start_utc: string;
  end_utc: string;
  slot_minutes: number;
  timezone: string;
  recur_json: string | null;
  created_at: string;
  color: string | null;
  kind: string;
  owner_name?: string | null;
  owner_picture?: string | null;
  owner_color?: string | null;
}

const POLL_COLUMNS =
  "id, owner_id, title, start_utc, end_utc, slot_minutes, timezone, recur_json, created_at, color, kind";

export interface VoteRow {
  user_id: string;
  start_utc: string;
  name: string;
  email: string;
  picture: string | null;
  color: string | null;
}

export interface PersonRow {
  id: string;
  name: string;
  picture: string | null;
  color: string | null;
  pretend: number;
}

export async function listAllPolls(db: D1Database): Promise<PollRow[]> {
  const result = await db
    .prepare(
      `SELECT p.id, p.owner_id, p.title, p.start_utc, p.end_utc, p.slot_minutes, p.timezone,
              p.recur_json, p.created_at, p.color, p.kind,
              u.name AS owner_name, u.picture AS owner_picture, u.color AS owner_color
       FROM ss_polls p
       LEFT JOIN ss_users u ON u.id = p.owner_id
       ORDER BY p.start_utc ASC LIMIT 200`,
    )
    .all<PollRow>();
  return result.results;
}

export async function getPoll(db: D1Database, id: string): Promise<PollRow | null> {
  return db
    .prepare(
      `SELECT ${POLL_COLUMNS}
       FROM ss_polls WHERE id = ?`,
    )
    .bind(id)
    .first<PollRow>();
}

// Slot lists are passed as one JSON array and expanded with json_each, so a write of
// up to 2000 slots is a single statement instead of one round trip per 40 rows.
function insertSlotsStatement(db: D1Database, pollId: string, slots: string[]): D1PreparedStatement {
  return db
    .prepare("INSERT OR IGNORE INTO ss_slots (poll_id, start_utc) SELECT ?, value FROM json_each(?)")
    .bind(pollId, JSON.stringify(slots));
}

function replaceVotesStatements(
  db: D1Database,
  pollId: string,
  userId: string,
  slots: string[],
): D1PreparedStatement[] {
  const statements = [
    db.prepare("DELETE FROM ss_votes WHERE poll_id = ? AND user_id = ?").bind(pollId, userId),
  ];
  if (slots.length) {
    statements.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO ss_votes (poll_id, user_id, start_utc) SELECT ?, ?, value FROM json_each(?)",
        )
        .bind(pollId, userId, JSON.stringify(slots)),
    );
  }
  return statements;
}

/** Creates the poll, its slots and (optionally) the owner's votes in one transaction. */
export async function insertPoll(
  db: D1Database,
  poll: PollRow,
  slots: string[],
  ownerVotes: string[] = [],
): Promise<void> {
  const statements = [
    db
      .prepare(
        `INSERT INTO ss_polls
          (id, owner_id, title, start_utc, end_utc, slot_minutes, timezone, recur_json, color, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        poll.id,
        poll.owner_id,
        poll.title,
        poll.start_utc,
        poll.end_utc,
        poll.slot_minutes,
        poll.timezone,
        poll.recur_json,
        poll.color,
        poll.kind,
      ),
  ];
  if (slots.length) statements.push(insertSlotsStatement(db, poll.id, slots));
  if (ownerVotes.length) statements.push(...replaceVotesStatements(db, poll.id, poll.owner_id, ownerVotes));
  await db.batch(statements);
}

/**
 * Replaces one person's votes atomically. For availability polls, `grow` also adds any
 * new slots and widens the poll window in the same transaction.
 */
export async function saveVotes(
  db: D1Database,
  pollId: string,
  userId: string,
  slots: string[],
  grow?: { startUtc: string; endUtc: string },
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  if (grow && slots.length) {
    statements.push(
      insertSlotsStatement(db, pollId, slots),
      db
        .prepare("UPDATE ss_polls SET start_utc = ?, end_utc = ? WHERE id = ?")
        .bind(grow.startUtc, grow.endUtc, pollId),
    );
  }
  statements.push(...replaceVotesStatements(db, pollId, userId, slots));
  await db.batch(statements);
}

export async function listAllSlots(
  db: D1Database,
): Promise<{ poll_id: string; start_utc: string }[]> {
  const result = await db
    .prepare("SELECT poll_id, start_utc FROM ss_slots ORDER BY start_utc ASC")
    .all<{ poll_id: string; start_utc: string }>();
  return result.results;
}

export async function listSlots(db: D1Database, pollId: string): Promise<string[]> {
  const result = await db
    .prepare("SELECT start_utc FROM ss_slots WHERE poll_id = ? ORDER BY start_utc ASC")
    .bind(pollId)
    .all<{ start_utc: string }>();
  return result.results.map((row) => row.start_utc);
}

export async function listVotes(db: D1Database, pollId: string): Promise<VoteRow[]> {
  const result = await db
    .prepare(
      `SELECT v.user_id, v.start_utc, u.name, u.email, u.picture, u.color
       FROM ss_votes v
       JOIN ss_users u ON u.id = v.user_id
       WHERE v.poll_id = ?
       ORDER BY u.name ASC, v.start_utc ASC`,
    )
    .bind(pollId)
    .all<VoteRow>();
  return result.results;
}

export async function listPeople(
  db: D1Database,
  pollId: string,
  currentUserId: string,
): Promise<PersonRow[]> {
  const result = await db
    .prepare(
      `SELECT id, name, picture, color, pretend FROM ss_users
       WHERE id = ?
          OR id IN (SELECT user_id FROM ss_votes WHERE poll_id = ?)
          OR id IN (SELECT user_id FROM ss_poll_guests WHERE poll_id = ?)
       ORDER BY pretend ASC, name ASC`,
    )
    .bind(currentUserId, pollId, pollId)
    .all<PersonRow>();
  return result.results;
}

export async function isPollGuest(db: D1Database, pollId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT u.id FROM ss_poll_guests g
       JOIN ss_users u ON u.id = g.user_id
       WHERE g.poll_id = ? AND g.user_id = ? AND u.pretend = 1`,
    )
    .bind(pollId, userId)
    .first<{ id: string }>();
  return Boolean(row);
}

export async function insertPretendGuest(
  db: D1Database,
  pollId: string,
  guest: { id: string; name: string; color: string },
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO ss_users (id, email, name, picture, color, pretend)
         VALUES (?, ?, ?, NULL, ?, 1)`,
      )
      .bind(guest.id, `${guest.id}@pretend.pick-a-time.invalid`, guest.name, guest.color),
    db.prepare("INSERT INTO ss_poll_guests (poll_id, user_id) VALUES (?, ?)").bind(pollId, guest.id),
  ]);
}

export async function removePretendGuest(db: D1Database, pollId: string, userId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM ss_votes WHERE poll_id = ? AND user_id = ?").bind(pollId, userId),
    db.prepare("DELETE FROM ss_poll_guests WHERE poll_id = ? AND user_id = ?").bind(pollId, userId),
    db.prepare("DELETE FROM ss_users WHERE id = ? AND pretend = 1").bind(userId),
  ]);
}

export async function clearPollVotes(db: D1Database, pollId: string): Promise<void> {
  await db.prepare("DELETE FROM ss_votes WHERE poll_id = ?").bind(pollId).run();
}

export async function updateProfile(
  db: D1Database,
  userId: string,
  patch: { name?: string; color?: string | null; picture?: string | null; pictureCustom?: boolean },
): Promise<void> {
  const current = await db
    .prepare("SELECT name, picture, color, picture_custom FROM ss_users WHERE id = ?")
    .bind(userId)
    .first<{ name: string; picture: string | null; color: string | null; picture_custom: number }>();
  if (!current) return;
  const name = patch.name ?? current.name;
  const color = patch.color === undefined ? current.color : patch.color;
  const picture = patch.picture === undefined ? current.picture : patch.picture;
  const custom =
    patch.pictureCustom === undefined ? current.picture_custom : patch.pictureCustom ? 1 : 0;
  await db
    .prepare("UPDATE ss_users SET name = ?, color = ?, picture = ?, picture_custom = ? WHERE id = ?")
    .bind(name, color, picture, custom, userId)
    .run();
}

export async function deletePoll(db: D1Database, pollId: string): Promise<void> {
  const guests = await db
    .prepare("SELECT user_id FROM ss_poll_guests WHERE poll_id = ?")
    .bind(pollId)
    .all<{ user_id: string }>();
  await db.batch([
    db.prepare("DELETE FROM ss_votes WHERE poll_id = ?").bind(pollId),
    db.prepare("DELETE FROM ss_slots WHERE poll_id = ?").bind(pollId),
    db.prepare("DELETE FROM ss_poll_guests WHERE poll_id = ?").bind(pollId),
    db.prepare("DELETE FROM ss_polls WHERE id = ?").bind(pollId),
    ...guests.results.map((guest) =>
      db.prepare("DELETE FROM ss_users WHERE id = ? AND pretend = 1").bind(guest.user_id),
    ),
  ]);
}

export function parseRecur(raw: string | null): RecurRule | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as RecurRule;
    if (!Array.isArray(value.days)) return null;
    return value;
  } catch {
    return null;
  }
}
