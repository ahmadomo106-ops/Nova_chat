// Instagram Giveaway Manager — API server (Bun + PostgreSQL, no dependencies)
import { SQL } from "bun";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const env = (k: string, def?: string) => {
  const v = process.env[k] ?? def;
  if (v === undefined) throw new Error(`Missing environment variable: ${k}`);
  return v;
};
const DATABASE_URL = env("DATABASE_URL");
const SETUP_KEY = env("SETUP_KEY");
const TOKEN_KEY = Buffer.from(env("TOKEN_KEY"), "hex");
if (TOKEN_KEY.length !== 32) throw new Error("TOKEN_KEY must be 64 hex characters");
if (SETUP_KEY.length < 12) throw new Error("SETUP_KEY must be at least 12 characters");
const PUBLIC_URL = env("PUBLIC_URL", "http://localhost:3000").replace(/\/$/, "");
const IG_APP_ID = env("IG_APP_ID", "");
const IG_APP_SECRET = env("IG_APP_SECRET", "");
const AUTH_URL = env("IG_AUTH_URL", "https://www.instagram.com/oauth/authorize");
const API_BASE = env("IG_API_BASE", "https://api.instagram.com");
const GRAPH = env("IG_GRAPH_BASE", "https://graph.instagram.com");
const VERSION = env("IG_GRAPH_VERSION", "v26.0");
const REDIRECT_URI = `${PUBLIC_URL}/oauth/callback`;

const sql = new SQL(DATABASE_URL);
await sql.unsafe(await Bun.file(new URL("./schema.sql", import.meta.url)).text());

class ApiError extends Error {
  constructor(public status: number, public code: string, public detail = "") { super(code); }
}
const fail = (status: number, code: string, detail = ""): never => { throw new ApiError(status, code, detail); };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const audit = (action: string, contestId: number | null, details = "", db: any = sql) =>
  db`INSERT INTO audit_log (action, contest_id, details) VALUES (${action}, ${contestId}, ${details})`;

function encrypt(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", TOKEN_KEY, iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}
function decrypt(blob: string) {
  const b = Buffer.from(blob, "base64");
  const d = createDecipheriv("aes-256-gcm", TOKEN_KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

// ---------- time ----------
function zonedToUtc(date: string, time: string, tz: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail(400, "invalid_date");
  let fmt!: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  } catch { fail(400, "invalid_timezone"); }
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (isNaN(naive)) fail(400, "invalid_date");
  const offset = (t: number) => {
    const p: any = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, +x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t;
  };
  let t = naive - offset(naive);
  t = naive - offset(t);
  return new Date(t);
}
function statusOf(c: any, now = Date.now()) {
  if (c.cancelled_at) return "cancelled";
  if (now < +new Date(c.starts_at)) return "scheduled";
  if (now < +new Date(c.ends_at)) return "active";
  return "ended";
}

// ---------- auth ----------
const attempts = new Map<string, { n: number; reset: number }>();
function rateLimit(key: string) {
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || a.reset < now) attempts.set(key, (a = { n: 0, reset: now + 15 * 60_000 }));
  if (++a.n > 10) fail(429, "too_many_attempts");
}
async function newSession(userId: number) {
  const token = randomBytes(32).toString("base64url");
  await sql`INSERT INTO sessions VALUES (${sha(token)}, ${userId}, now() + interval '30 days')`;
  return { token };
}
async function requireUser(req: Request): Promise<number> {
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) fail(401, "unauthorized");
  const [s] = await sql`SELECT user_id FROM sessions WHERE token_hash = ${sha(token!)} AND expires_at > now()`;
  if (!s) fail(401, "unauthorized");
  return s.user_id;
}

// ---------- Instagram (official API only) ----------
async function igFetch(url: string | URL, init?: RequestInit): Promise<any> {
  let r: Response;
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }); }
  catch { return fail(502, "instagram_unreachable"); }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.error) fail(502, "instagram_error", String(j.error?.message ?? j.error_message ?? r.status));
  return j;
}
async function igAccount(userId: number) {
  const [a] = await sql`SELECT * FROM ig_accounts WHERE user_id = ${userId}`;
  if (!a) fail(409, "instagram_not_connected");
  let token = decrypt(a.token_enc);
  const left = +new Date(a.expires_at) - Date.now();
  if (left <= 0) fail(409, "instagram_token_expired");
  if (left < 10 * 86400_000) {
    try {
      const j = await igFetch(`${GRAPH}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
      token = j.access_token;
      await sql`UPDATE ig_accounts SET token_enc = ${encrypt(token)}, expires_at = ${new Date(Date.now() + j.expires_in * 1000)} WHERE user_id = ${userId}`;
    } catch { /* the current token is still valid; retry on a later request */ }
  }
  return { token, username: String(a.username).toLowerCase() };
}
async function igPages(path: string, token: string, onPage: (items: any[]) => boolean | void) {
  let next: string | undefined = `${GRAPH}/${VERSION}/${path}`;
  for (let i = 0; next; i++) {
    if (i >= 2000) fail(502, "instagram_error", "pagination limit reached; sync incomplete");
    const u: URL = new URL(next);
    if (u.origin !== new URL(GRAPH).origin) fail(502, "instagram_error", "unexpected pagination host");
    u.searchParams.set("access_token", token);
    const j = await igFetch(u);
    if (onPage(j.data ?? []) === true) return;
    next = j.paging?.next;
  }
}
const shortcodeOf = (url: string) =>
  url.match(/^https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(?:reel|reels|p|tv)\/([\w-]+)/)?.[1];

async function findMediaId(link: string, token: string) {
  const code = shortcodeOf(link);
  let id: string | null = null;
  await igPages("me/media?fields=id,permalink&limit=100", token, (items) => {
    const m = items.find((x) => x.permalink && shortcodeOf(x.permalink) === code);
    if (m) { id = m.id; return true; }
  });
  if (!id) fail(404, "reel_not_found");
  return id!;
}
function countMentions(text: string, self: string) {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![\w.@])@([A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_])?)/g)) found.add(m[1].toLowerCase());
  found.delete(self);
  return found.size;
}

async function syncContest(userId: number, c: any) {
  if (c.cancelled_at) fail(409, "contest_cancelled");
  if (statusOf(c) === "scheduled") fail(409, "contest_not_started");
  if (!c.reel_url) fail(409, "no_reel_link");
  const acc = await igAccount(userId);
  const mediaId = c.media_id ?? (await findMediaId(c.reel_url, acc.token));
  const startedAt = new Date();
  const comments: any[] = [];
  await igPages(`${mediaId}/comments?fields=id,text,timestamp,username,from&limit=50`, acc.token, (items) => { comments.push(...items); });
  comments.sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp));
  return sql.begin(async (tx) => {
    const [fresh] = await tx`SELECT * FROM contests WHERE id = ${c.id} FOR UPDATE`;
    const [{ count }] = await tx`SELECT count(*)::int AS count FROM draws WHERE contest_id = ${c.id}`;
    if (count > 0) fail(409, "already_drawn");
    if (fresh.cancelled_at) fail(409, "contest_cancelled");
    let outside = 0, unreadable = 0;
    for (const cm of comments) {
      const username = String(cm.username ?? cm.from?.username ?? "").toLowerCase();
      if (!username || !cm.id || !cm.timestamp) { unreadable++; continue; }
      if (username === acc.username) continue;
      const at = new Date(cm.timestamp);
      if (at < new Date(fresh.starts_at) || at > new Date(fresh.ends_at)) { outside++; continue; }
      const text = String(cm.text ?? "");
      const ok = countMentions(text, username) >= fresh.mentions_required;
      const status = !ok ? "excluded" : fresh.req_follow || fresh.req_like ? "pending" : "eligible";
      const key = fresh.allow_multiple_entries ? `c:${cm.id}` : `u:${username}`;
      // A later valid comment may replace an earlier automatic rejection; manual decisions are never overwritten.
      await tx`INSERT INTO participants (contest_id, username, entry_key, comment_id, comment_text, commented_at, source, status, reason)
        VALUES (${c.id}, ${username}, ${key}, ${cm.id}, ${text}, ${at}, 'instagram', ${status}, ${ok ? "" : "auto:mentions"})
        ON CONFLICT (contest_id, entry_key) DO UPDATE
          SET comment_id = excluded.comment_id, comment_text = excluded.comment_text, commented_at = excluded.commented_at,
              status = excluded.status, reason = excluded.reason
          WHERE participants.reason = 'auto:mentions' AND excluded.status <> 'excluded'`;
    }
    await tx`UPDATE contests SET media_id = ${mediaId}, last_sync_at = ${startedAt} WHERE id = ${c.id}`;
    await audit("sync", c.id, `comments=${comments.length} outside_window=${outside} unreadable=${unreadable}`, tx);
    return { fetched: comments.length, outside, unreadable };
  });
}

// ---------- contests ----------
function parseContest(b: any) {
  const prize_name = String(b.prize_name ?? "").trim();
  if (!prize_name || prize_name.length > 200) fail(400, "invalid_prize_name");
  const reel_url = String(b.reel_url ?? "").trim();
  if (reel_url && !shortcodeOf(reel_url)) fail(400, "invalid_reel_url");
  const winners_count = Number(b.winners_count);
  if (!Number.isInteger(winners_count) || winners_count < 1 || winners_count > 100) fail(400, "invalid_winners_count");
  const mentions_required = Number(b.mentions_required ?? 0);
  if (!Number.isInteger(mentions_required) || mentions_required < 0 || mentions_required > 20) fail(400, "invalid_mentions");
  const timezone = String(b.timezone ?? "");
  const starts_at = zonedToUtc(String(b.start_date), String(b.start_time), timezone);
  const ends_at = zonedToUtc(String(b.end_date), String(b.end_time), timezone);
  if (ends_at <= starts_at) fail(400, "end_before_start");
  if (+ends_at <= Date.now()) fail(400, "end_in_past");
  let prize_image: string | null = null;
  if (b.prize_image) {
    prize_image = String(b.prize_image);
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(prize_image) || prize_image.length > 7_000_000) fail(400, "invalid_image");
  }
  return {
    prize_name, reel_url, winners_count, mentions_required, timezone, starts_at, ends_at, prize_image,
    description: String(b.description ?? "").slice(0, 5000),
    req_follow: !!b.req_follow, req_like: !!b.req_like, req_comment: b.req_comment !== false,
    allow_multiple_entries: !!b.allow_multiple_entries, allow_repeat_winner: !!b.allow_repeat_winner,
  };
}
async function ownContest(userId: number, id: number, db: any = sql, lock = false) {
  const rows = lock
    ? await db`SELECT * FROM contests WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`
    : await db`SELECT * FROM contests WHERE id = ${id} AND user_id = ${userId}`;
  if (!rows[0]) fail(404, "not_found");
  return rows[0];
}
const asJson = (v: any) => (typeof v === "string" ? JSON.parse(v) : v);
async function contestView(c: any) {
  const [n] = await sql`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status='eligible')::int AS eligible,
      count(*) FILTER (WHERE status='pending')::int AS pending,
      count(*) FILTER (WHERE status='excluded')::int AS excluded
    FROM participants WHERE contest_id = ${c.id}`;
  const draws = await sql`SELECT round, winners, reason, drawn_at, hash FROM draws WHERE contest_id = ${c.id} ORDER BY round DESC`;
  return { ...c, user_id: undefined, status: statusOf(c), counts: n, draws: draws.map((d: any) => ({ ...d, winners: asJson(d.winners) })), server_now: new Date() };
}

async function runDraw(userId: number, id: number, b: any) {
  return sql.begin(async (tx) => {
    const c = await ownContest(userId, id, tx, true);
    const st = statusOf(c);
    if (st === "cancelled") fail(409, "contest_cancelled");
    if (st !== "ended") fail(409, "contest_not_ended");
    if (c.reel_url && (!c.last_sync_at || new Date(c.last_sync_at) < new Date(c.ends_at))) fail(409, "sync_required");
    const prev = await tx`SELECT round, winners, hash FROM draws WHERE contest_id = ${id} ORDER BY round DESC`;
    const round = prev.length + 1;
    if (Number(b.expected_round) !== round) fail(409, "stale_round");
    const reason = String(b.reason ?? "").trim();
    if (round > 1 && reason.length < 3) fail(400, "reason_required");
    const [{ count: pending }] = await tx`SELECT count(*)::int AS count FROM participants WHERE contest_id = ${id} AND status = 'pending'`;
    if (pending > 0) fail(409, "pending_review");
    const past = new Set<string>(prev.flatMap((d: any) => asJson(d.winners)));
    const rows = await tx`SELECT username FROM participants WHERE contest_id = ${id} AND status = 'eligible' ORDER BY id`;
    let pool: string[] = rows.map((r: any) => r.username);
    if (round > 1 && b.exclude_previous !== false) pool = pool.filter((u) => !past.has(u));
    if (!pool.length) fail(409, "no_eligible_participants");
    if (!c.allow_repeat_winner && new Set(pool).size < c.winners_count) fail(409, "not_enough_participants");
    const snapshot = [...pool];
    const winners: string[] = [];
    let left = [...pool];
    while (winners.length < c.winners_count) {
      const w = left[randomInt(left.length)]; // CSPRNG, unbiased
      winners.push(w);
      if (!c.allow_repeat_winner) left = left.filter((u) => u !== w);
    }
    const drawn_at = new Date();
    const prev_hash = prev[0]?.hash ?? "genesis";
    const hash = sha(JSON.stringify([id, round, winners, snapshot, reason, drawn_at.toISOString(), prev_hash]));
    await tx`INSERT INTO draws (contest_id, round, winners, pool, reason, drawn_at, prev_hash, hash)
      VALUES (${id}, ${round}, ${winners}::jsonb, ${snapshot}::jsonb, ${reason}, ${drawn_at}, ${prev_hash}, ${hash})`;
    await audit(round === 1 ? "draw" : "redraw", id, reason, tx);
    return { round, winners, drawn_at, hash, wheel: [...new Set(snapshot)] };
  });
}

// ---------- routes ----------
type Ctx = { req: Request; url: URL; body: any; user: number; p: string[]; ip: string };
const routes: { m: string; re: RegExp; open?: boolean; h: (c: Ctx) => Promise<any> }[] = [];
const on = (m: string, re: RegExp, h: (c: Ctx) => Promise<any>, open = false) => routes.push({ m, re, h, open });

on("GET", /^\/api\/health$/, async () => {
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM users`;
  return { ok: true, app: "instagram-giveaway-manager", needs_setup: count === 0 };
}, true);
on("POST", /^\/api\/setup$/, async ({ body, ip }) => {
  rateLimit(`setup:${ip}`);
  if (!timingSafeEqual(Buffer.from(sha(String(body.setup_key ?? ""))), Buffer.from(sha(SETUP_KEY)))) fail(403, "wrong_setup_key");
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) fail(400, "invalid_email");
  if (String(body.password ?? "").length < 10) fail(400, "weak_password");
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM users`;
  if (count > 0) fail(409, "already_setup");
  const [u] = await sql`INSERT INTO users (email, password_hash) VALUES (${email}, ${await Bun.password.hash(body.password)}) RETURNING id`;
  await audit("setup", null);
  return newSession(u.id);
}, true);
on("POST", /^\/api\/login$/, async ({ body, ip }) => {
  rateLimit(`login:${ip}`);
  const [u] = await sql`SELECT * FROM users WHERE email = ${String(body.email ?? "").trim().toLowerCase()}`;
  if (!u || !(await Bun.password.verify(String(body.password ?? "") || "-", u.password_hash))) fail(401, "wrong_credentials");
  attempts.delete(`login:${ip}`);
  await audit("login", null);
  return newSession(u.id);
}, true);
on("POST", /^\/api\/logout$/, async ({ req }) => {
  await sql`DELETE FROM sessions WHERE token_hash = ${sha(req.headers.get("authorization")!.slice(7))}`;
  return { ok: true };
});
on("POST", /^\/api\/password$/, async ({ body, user, ip }) => {
  rateLimit(`password:${ip}`);
  const [u] = await sql`SELECT * FROM users WHERE id = ${user}`;
  if (!(await Bun.password.verify(String(body.current ?? "") || "-", u.password_hash))) fail(403, "wrong_credentials");
  if (String(body.next ?? "").length < 10) fail(400, "weak_password");
  await sql`UPDATE users SET password_hash = ${await Bun.password.hash(body.next)} WHERE id = ${user}`;
  await sql`DELETE FROM sessions WHERE user_id = ${user}`;
  await audit("password_changed", null);
  return newSession(user);
});
on("GET", /^\/api\/dashboard$/, async ({ user }) => {
  const [s] = await sql`SELECT
      count(*) FILTER (WHERE cancelled_at IS NULL AND starts_at <= now() AND ends_at > now())::int AS active,
      count(*) FILTER (WHERE cancelled_at IS NULL AND ends_at <= now())::int AS ended
    FROM contests WHERE user_id = ${user}`;
  const [p] = await sql`SELECT count(*)::int AS n FROM participants p JOIN contests c ON c.id = p.contest_id WHERE c.user_id = ${user}`;
  const contests = await sql`SELECT id, prize_name, starts_at, ends_at, cancelled_at FROM contests WHERE user_id = ${user} ORDER BY id DESC`;
  return { ...s, participants: p.n, contests: contests.map((c: any) => ({ ...c, status: statusOf(c) })) };
});
on("GET", /^\/api\/winners$/, async ({ user }) => {
  const rows = await sql`SELECT d.round, d.winners, d.reason, d.drawn_at, c.prize_name, c.id AS contest_id
    FROM draws d JOIN contests c ON c.id = d.contest_id WHERE c.user_id = ${user} ORDER BY d.drawn_at DESC`;
  return rows.map((d: any) => ({ ...d, winners: asJson(d.winners) }));
});
on("GET", /^\/api\/audit$/, async () => sql`SELECT action, contest_id, details, at FROM audit_log ORDER BY id DESC LIMIT 200`);

on("POST", /^\/api\/contests$/, async ({ body, user }) => {
  const c = parseContest(body);
  const [row] = await sql`INSERT INTO contests ${sql({ ...c, user_id: user })} RETURNING *`;
  await audit("contest_created", row.id);
  return contestView(row);
});
on("GET", /^\/api\/contests\/(\d+)$/, async ({ user, p }) => contestView(await ownContest(user, +p[0])));
on("PUT", /^\/api\/contests\/(\d+)$/, async ({ body, user, p }) => {
  const old = await ownContest(user, +p[0]);
  if (statusOf(old) !== "scheduled") fail(409, "contest_locked");
  const c: any = parseContest(body);
  if (!c.prize_image) c.prize_image = old.prize_image;
  const [row] = await sql`UPDATE contests SET ${sql({ ...c, media_id: null })} WHERE id = ${old.id} RETURNING *`;
  await audit("contest_updated", old.id);
  return contestView(row);
});
on("POST", /^\/api\/contests\/(\d+)\/cancel$/, async ({ user, p }) => {
  const row = await sql.begin(async (tx) => {
    const c = await ownContest(user, +p[0], tx, true);
    if (c.cancelled_at) fail(409, "contest_cancelled");
    const [{ count }] = await tx`SELECT count(*)::int AS count FROM draws WHERE contest_id = ${c.id}`;
    if (count > 0) fail(409, "already_drawn");
    const [r] = await tx`UPDATE contests SET cancelled_at = now() WHERE id = ${c.id} RETURNING *`;
    await audit("contest_cancelled", c.id, "", tx);
    return r;
  });
  return contestView(row);
});
on("POST", /^\/api\/contests\/(\d+)\/sync$/, async ({ user, p }) => syncContest(user, await ownContest(user, +p[0])));
on("GET", /^\/api\/contests\/(\d+)\/participants$/, async ({ user, p }) => {
  await ownContest(user, +p[0]);
  return sql`SELECT id, username, comment_text, commented_at, source, status, reason FROM participants WHERE contest_id = ${+p[0]} ORDER BY commented_at, id`;
});
on("POST", /^\/api\/contests\/(\d+)\/participants$/, async ({ body, user, p }) => {
  const username = String(body.username ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/.test(username)) fail(400, "invalid_username");
  return sql.begin(async (tx) => {
    const c = await ownContest(user, +p[0], tx, true);
    const st = statusOf(c);
    if (st !== "active") fail(409, st === "ended" ? "contest_ended" : st === "cancelled" ? "contest_cancelled" : "contest_not_started");
    const key = c.allow_multiple_entries ? `m:${randomBytes(8).toString("hex")}` : `u:${username}`;
    const rows = await tx`INSERT INTO participants (contest_id, username, entry_key, commented_at, source, status)
      VALUES (${c.id}, ${username}, ${key}, now(), 'manual', ${c.req_follow || c.req_like ? "pending" : "eligible"})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!rows.length) fail(409, "duplicate_participant");
    await audit("participant_added", c.id, username, tx);
    return { ok: true };
  });
});
on("POST", /^\/api\/contests\/(\d+)\/review$/, async ({ body, user, p }) => {
  const status = String(body.status);
  const reason = String(body.reason ?? "").trim();
  if (!["eligible", "excluded"].includes(status)) fail(400, "invalid_status");
  if (status === "excluded" && reason.length < 2) fail(400, "reason_required");
  return sql.begin(async (tx) => {
    const c = await ownContest(user, +p[0], tx, true);
    if (c.cancelled_at) fail(409, "contest_cancelled");
    const [{ count }] = await tx`SELECT count(*)::int AS count FROM draws WHERE contest_id = ${c.id}`;
    if (count > 0 && status === "eligible") fail(409, "already_drawn");
    let rows;
    if (body.all_pending === true && status === "eligible") {
      rows = await tx`UPDATE participants SET status = 'eligible', reason = '' WHERE contest_id = ${c.id} AND status = 'pending' RETURNING username`;
    } else {
      rows = await tx`UPDATE participants SET status = ${status}, reason = ${status === "excluded" ? reason : ""} WHERE contest_id = ${c.id} AND id = ${Number(body.id)} RETURNING username`;
      if (!rows.length) fail(404, "not_found");
    }
    await audit(`participant_${status}`, c.id, `${rows.map((r: any) => r.username).join(",")} ${reason}`, tx);
    return { updated: rows.length };
  });
});
on("POST", /^\/api\/contests\/(\d+)\/draw$/, async ({ body, user, p }) => runDraw(user, +p[0], body));

on("GET", /^\/api\/instagram$/, async ({ user }) => {
  const [a] = await sql`SELECT username, expires_at FROM ig_accounts WHERE user_id = ${user}`;
  return { configured: !!(IG_APP_ID && IG_APP_SECRET), redirect_uri: REDIRECT_URI, account: a ?? null };
});
on("POST", /^\/api\/instagram\/connect$/, async ({ user }) => {
  if (!IG_APP_ID || !IG_APP_SECRET) fail(409, "meta_keys_missing");
  const state = randomBytes(24).toString("base64url");
  await sql`INSERT INTO oauth_states VALUES (${state}, ${user}, now() + interval '10 minutes')`;
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({ client_id: IG_APP_ID, redirect_uri: REDIRECT_URI, response_type: "code",
    scope: "instagram_business_basic,instagram_business_manage_comments", state }).toString();
  return { url: u.toString() };
});
on("DELETE", /^\/api\/instagram$/, async ({ user }) => {
  await sql`DELETE FROM ig_accounts WHERE user_id = ${user}`;
  await audit("instagram_disconnected", null);
  return { ok: true };
});
on("GET", /^\/oauth\/callback$/, async ({ url }) => {
  const page = (msg: string, status = 200) => new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="background:#09070f;color:#f5c542;font:20px sans-serif;text-align:center;padding:20vh 24px">${msg}</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const [s] = await sql`DELETE FROM oauth_states WHERE state = ${url.searchParams.get("state") ?? ""} AND expires_at > now() RETURNING user_id`;
  const code = url.searchParams.get("code");
  if (!s || !code) return page("Connection failed or link expired. Return to the app and try again.", 400);
  try {
    const short = await igFetch(`${API_BASE}/oauth/access_token`, { method: "POST", body: new URLSearchParams({
      client_id: IG_APP_ID, client_secret: IG_APP_SECRET, grant_type: "authorization_code", redirect_uri: REDIRECT_URI, code }) });
    const shortToken = short.access_token ?? short.data?.[0]?.access_token;
    const long = await igFetch(`${GRAPH}/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: IG_APP_SECRET, access_token: shortToken })}`);
    const me = await igFetch(`${GRAPH}/${VERSION}/me?${new URLSearchParams({ fields: "user_id,username", access_token: long.access_token })}`);
    const exp = new Date(Date.now() + long.expires_in * 1000);
    await sql`INSERT INTO ig_accounts VALUES (${s.user_id}, ${String(me.user_id)}, ${me.username}, ${encrypt(long.access_token)}, ${exp})
      ON CONFLICT (user_id) DO UPDATE SET ig_user_id = excluded.ig_user_id, username = excluded.username, token_enc = excluded.token_enc, expires_at = excluded.expires_at`;
    await audit("instagram_connected", null, me.username);
    return page("✓ Instagram connected. You can return to the app.");
  } catch (e) {
    console.error("oauth callback:", e instanceof ApiError ? `${e.code} ${e.detail}` : e);
    return page("Instagram refused the connection. Check the app settings in Meta and try again.", 502);
  }
}, true);

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS" };
const server = Bun.serve({
  port: Number(env("PORT", "3000")),
  maxRequestBodySize: 8 * 1024 * 1024,
  async fetch(req, srv) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    try {
      for (const r of routes) {
        const m = r.m === req.method && url.pathname.match(r.re);
        if (!m) continue;
        const user = r.open ? 0 : await requireUser(req);
        let body: any = {};
        if (req.method === "POST" || req.method === "PUT") body = (await req.json().catch(() => null)) ?? {};
        const ip = (process.env.TRUST_PROXY === "1" && req.headers.get("x-forwarded-for")?.split(",").pop()?.trim()) || srv.requestIP(req)?.address || "?";
        const out = await r.h({ req, url, body, user, p: m.slice(1), ip });
        return out instanceof Response ? out : Response.json(out, { headers: cors });
      }
      return Response.json({ error: "not_found" }, { status: 404, headers: cors });
    } catch (e) {
      if (e instanceof ApiError) return Response.json({ error: e.code, detail: e.detail }, { status: e.status, headers: cors });
      console.error(e);
      return Response.json({ error: "server_error" }, { status: 500, headers: cors });
    }
  },
});
console.log(`Giveaway server listening on :${server.port}`);
