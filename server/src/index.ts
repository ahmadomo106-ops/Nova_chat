// Instagram Giveaway Manager — API server (Bun + PostgreSQL, no dependencies)
import { SQL } from "bun";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const env = (k: string, def?: string) => {
  const v = process.env[k] ?? def;
  if (v === undefined) throw new Error(`Missing environment variable: ${k}`);
  return v;
};
const DATABASE_URL = env("DATABASE_URL");
const SETUP_KEY = env("SETUP_KEY");
if (SETUP_KEY.length < 12) throw new Error("SETUP_KEY must be at least 12 characters");
const PUBLIC_URL = env("PUBLIC_URL", "http://localhost:3000").replace(/\/$/, "");
const sql = new SQL(DATABASE_URL);
await sql.unsafe(await Bun.file(new URL("./schema.sql", import.meta.url)).text());

class ApiError extends Error {
  constructor(public status: number, public code: string, public detail = "") { super(code); }
}
const fail = (status: number, code: string, detail = ""): never => { throw new ApiError(status, code, detail); };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const audit = (action: string, contestId: number | null, details = "", db: any = sql) =>
  db`INSERT INTO audit_log (action, contest_id, details) VALUES (${action}, ${contestId}, ${details})`;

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
function rateLimit(key: string, max = 10) {
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || a.reset < now) attempts.set(key, (a = { n: 0, reset: now + 15 * 60_000 }));
  if (++a.n > max) fail(429, "too_many_attempts");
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

// ---------- public registration ----------
const newCode = () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("");
function cleanUsername(v: unknown) {
  const u = String(v ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/.test(u)) fail(400, "invalid_username");
  return u;
}
async function addParticipant(where: { id?: number; slug?: string; user?: number }, raw: unknown, source: "link" | "manual", ip = "") {
  const username = cleanUsername(raw);
  return sql.begin(async (tx) => {
    const [c] = source === "link"
      ? await tx`SELECT * FROM contests WHERE slug = ${where.slug!} FOR UPDATE`
      : await tx`SELECT * FROM contests WHERE id = ${where.id!} AND user_id = ${where.user!} FOR UPDATE`;
    if (!c) fail(404, "not_found");
    const st = statusOf(c);
    if (st !== "active") fail(409, st === "ended" ? "contest_ended" : st === "cancelled" ? "contest_cancelled" : "contest_not_started");
    // Generous on purpose: mobile carriers put many people behind one IP address.
    if (source === "link") rateLimit(`join:${c.id}:${ip}`, 40);
    const code = newCode();
    const rows = await tx`INSERT INTO participants (contest_id, username, entry_key, code, source, status)
      VALUES (${c.id}, ${username}, ${username}, ${code}, ${source}, 'eligible')
      ON CONFLICT DO NOTHING RETURNING id`;
    // An existing code is never shown again, otherwise anyone could look up someone else's code.
    if (!rows.length) fail(409, "duplicate_participant");
    if (source === "manual") await audit("participant_added", c.id, username, tx);
    return { ok: true, username, code };
  });
}

// ---------- contests ----------
function parseContest(b: any) {
  const prize_name = String(b.prize_name ?? "").trim();
  if (!prize_name || prize_name.length > 200) fail(400, "invalid_prize_name");
  const winners_count = Number(b.winners_count);
  if (!Number.isInteger(winners_count) || winners_count < 1 || winners_count > 100) fail(400, "invalid_winners_count");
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
    prize_name, winners_count, timezone, starts_at, ends_at, prize_image,
    description: String(b.description ?? "").slice(0, 5000),
    req_follow: !!b.req_follow, req_like: !!b.req_like,
    allow_repeat_winner: !!b.allow_repeat_winner,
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
      count(*) FILTER (WHERE status='excluded')::int AS excluded
    FROM participants WHERE contest_id = ${c.id}`;
  const draws = await sql`SELECT round, winners, reason, drawn_at, hash FROM draws WHERE contest_id = ${c.id} ORDER BY round DESC`;
  const winners = draws.length ? await sql`SELECT w.username,
      (SELECT code FROM participants p WHERE p.contest_id = ${c.id} AND p.username = w.username LIMIT 1) AS code,
      EXISTS (SELECT 1 FROM winner_confirmations k WHERE k.contest_id = ${c.id} AND k.username = w.username) AS confirmed
    FROM (SELECT DISTINCT jsonb_array_elements_text(winners) AS username FROM draws
          WHERE contest_id = ${c.id} AND round = ${draws[0].round}) w ORDER BY 1` : [];
  return { ...c, winners, link: `${PUBLIC_URL}/j/${c.slug}`, user_id: undefined, status: statusOf(c), counts: n, draws: draws.map((d: any) => ({ ...d, winners: asJson(d.winners) })), server_now: new Date() };
}

async function runDraw(userId: number, id: number, b: any) {
  return sql.begin(async (tx) => {
    const c = await ownContest(userId, id, tx, true);
    const st = statusOf(c);
    if (st === "cancelled") fail(409, "contest_cancelled");
    if (st !== "ended") fail(409, "contest_not_ended");
    const prev = await tx`SELECT round, winners, hash FROM draws WHERE contest_id = ${id} ORDER BY round DESC`;
    const round = prev.length + 1;
    if (Number(b.expected_round) !== round) fail(409, "stale_round");
    const reason = String(b.reason ?? "").trim();
    const replace = round > 1 ? String(b.replace ?? "") : "";
    let kept: string[] = [];
    let need = c.winners_count;
    if (round > 1) {
      if (reason.length < 3) fail(400, "reason_required");
      const current: string[] = asJson(prev[0].winners);
      if (!current.includes(replace)) fail(400, "invalid_winner");
      const [k] = await tx`SELECT 1 FROM winner_confirmations WHERE contest_id = ${id} AND username = ${replace}`;
      if (k) fail(409, "winner_confirmed");
      kept = current.filter((u) => u !== replace);
      need = c.winners_count - kept.length;
      // The replaced person is out for good, with the reason on record.
      await tx`UPDATE participants SET status = 'excluded', reason = ${reason} WHERE contest_id = ${id} AND username = ${replace}`;
    }
    const rows = await tx`SELECT username FROM participants WHERE contest_id = ${id} AND status = 'eligible' ORDER BY id`;
    let pool: string[] = rows.map((r: any) => r.username);
    if (!c.allow_repeat_winner) pool = pool.filter((u) => !kept.includes(u));
    if (!pool.length) fail(409, "no_eligible_participants");
    if (!c.allow_repeat_winner && pool.length < need) fail(409, "not_enough_participants");
    const snapshot = [...pool];
    const fresh: string[] = [];
    let left = [...pool];
    while (fresh.length < need) {
      const w = left[randomInt(left.length)]; // CSPRNG, unbiased
      fresh.push(w);
      if (!c.allow_repeat_winner) left = left.filter((u) => u !== w);
    }
    const winners = [...kept, ...fresh];
    const drawn_at = new Date();
    const prev_hash = prev[0]?.hash ?? "genesis";
    const hash = sha(JSON.stringify([id, round, winners, snapshot, reason, drawn_at.toISOString(), prev_hash]));
    await tx`INSERT INTO draws (contest_id, round, winners, pool, reason, drawn_at, prev_hash, hash)
      VALUES (${id}, ${round}, ${winners}::jsonb, ${snapshot}::jsonb, ${reason}, ${drawn_at}, ${prev_hash}, ${hash})`;
    await audit(round === 1 ? "draw" : "redraw", id, replace ? `${replace}: ${reason}` : "", tx);
    return { round, winners: fresh, drawn_at, hash, wheel: snapshot };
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
  const [row] = await sql`INSERT INTO contests ${sql({ ...c, user_id: user, slug: randomBytes(9).toString("base64url") })} RETURNING *`;
  await audit("contest_created", row.id);
  return contestView(row);
});
on("GET", /^\/api\/contests\/(\d+)$/, async ({ user, p }) => contestView(await ownContest(user, +p[0])));
on("PUT", /^\/api\/contests\/(\d+)$/, async ({ body, user, p }) => {
  const old = await ownContest(user, +p[0]);
  if (statusOf(old) !== "scheduled") fail(409, "contest_locked");
  const c: any = parseContest(body);
  if (!c.prize_image) c.prize_image = old.prize_image;
  const [row] = await sql`UPDATE contests SET ${sql(c)} WHERE id = ${old.id} RETURNING *`;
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
on("GET", /^\/api\/contests\/(\d+)\/participants$/, async ({ user, p }) => {
  await ownContest(user, +p[0]);
  return sql`SELECT id, username, code, registered_at, source, status, reason FROM participants WHERE contest_id = ${+p[0]} ORDER BY id`;
});
on("POST", /^\/api\/contests\/(\d+)\/participants$/, async ({ body, user, p }) => addParticipant({ id: +p[0], user }, body.username, "manual"));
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
    const rows = await tx`UPDATE participants SET status = ${status}, reason = ${status === "excluded" ? reason : ""} WHERE contest_id = ${c.id} AND id = ${Number(body.id)} RETURNING username`;
    if (!rows.length) fail(404, "not_found");
    await audit(`participant_${status}`, c.id, `${rows.map((r: any) => r.username).join(",")} ${reason}`, tx);
    return { updated: rows.length };
  });
});
on("POST", /^\/api\/contests\/(\d+)\/draw$/, async ({ body, user, p }) => runDraw(user, +p[0], body));

on("POST", /^\/api\/contests\/(\d+)\/confirm$/, async ({ body, user, p }) => {
  return sql.begin(async (tx) => {
    const c = await ownContest(user, +p[0], tx, true);
    const [d] = await tx`SELECT winners FROM draws WHERE contest_id = ${c.id} ORDER BY round DESC LIMIT 1`;
    const username = String(body.username ?? "");
    if (!d || !asJson(d.winners).includes(username)) fail(400, "invalid_winner");
    await tx`INSERT INTO winner_confirmations (contest_id, username) VALUES (${c.id}, ${username}) ON CONFLICT DO NOTHING`;
    await audit("winner_confirmed", c.id, username, tx);
    return { ok: true };
  });
});

const joinPage = await Bun.file(new URL("./join.html", import.meta.url)).text();
on("GET", /^\/j\/([\w-]+)$/, async () => new Response(joinPage, { headers: {
  "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } }), true);
on("GET", /^\/api\/public\/([\w-]+)$/, async ({ p }) => {
  const [c] = await sql`SELECT * FROM contests WHERE slug = ${p[0]}`;
  if (!c) fail(404, "not_found");
  return { prize_name: c.prize_name, prize_image: c.prize_image, description: c.description, winners_count: c.winners_count,
    req_follow: c.req_follow, req_like: c.req_like, starts_at: c.starts_at, ends_at: c.ends_at, status: statusOf(c), server_now: new Date() };
}, true);
on("POST", /^\/api\/public\/([\w-]+)\/join$/, async ({ body, p, ip }) => addParticipant({ slug: p[0] }, body.username, "link", ip), true);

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
        const ip = (process.env.TRUST_PROXY === "1" && (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim())) || srv.requestIP(req)?.address || "?";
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
