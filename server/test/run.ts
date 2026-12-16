// Integration tests: real server + real PostgreSQL + a local stub that imitates Meta's endpoints (tests only).
//   TEST_DATABASE_URL=postgres://user@localhost:5432/giveaway_test bun test/run.ts   (the database is wiped!)
import { SQL } from "bun";
const DB = process.env.TEST_DATABASE_URL;
if (!DB || !/test/.test(DB)) throw new Error("Set TEST_DATABASE_URL to a disposable database whose name contains 'test'");
const sql = new SQL(DB);
await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");

let comments: any[] = [];
const stub = Bun.serve({ port: 4567, fetch(req) {
  const u = new URL(req.url), p = u.pathname;
  if (p === "/oauth/access_token") return Response.json({ access_token: "short" });
  if (p === "/access_token") return Response.json({ access_token: "LONG_SECRET_TOKEN", expires_in: 5184000 });
  if (p === "/v26.0/me") return Response.json({ user_id: "99", username: "shop_owner" });
  if (p === "/v26.0/me/media") return Response.json({ data: [{ id: "m1", permalink: "https://www.instagram.com/reel/ABC123/" }] });
  if (p === "/v26.0/m1/comments") {
    const page = +(u.searchParams.get("page") ?? 0);
    return Response.json({ data: comments.slice(page * 2, page * 2 + 2),
      paging: (page + 1) * 2 < comments.length ? { next: `http://localhost:4567${p}?page=${page + 1}` } : {} });
  }
  return Response.json({ error: { message: "unknown " + p } }, { status: 404 });
}});

const S = "http://localhost:3999";
const srv = Bun.spawn(["bun", new URL("../src/index.ts", import.meta.url).pathname], { stdout: "ignore", stderr: "ignore", env: {
  ...process.env, PORT: "3999", DATABASE_URL: DB, SETUP_KEY: "test-setup-key-123", TOKEN_KEY: "ab".repeat(32),
  PUBLIC_URL: S, IG_APP_ID: "1", IG_APP_SECRET: "s", IG_API_BASE: "http://localhost:4567", IG_GRAPH_BASE: "http://localhost:4567" }});
for (let i = 0; i < 50; i++) { try { await fetch(S + "/api/health"); break; } catch { await Bun.sleep(200); } }

let token = "", passed = 0, failed = 0;
const call = async (path: string, body?: any, method?: string) => {
  const r = await fetch(S + path, { method: method ?? (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", authorization: "Bearer " + token }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: (await r.json().catch(() => null)) as any };
};
const check = (name: string, ok: boolean, info: any = "") => {
  ok ? passed++ : failed++; console.log(`${ok ? "  ✓" : "  ✗"} ${name}${ok ? "" : "  → " + JSON.stringify(info)}`);
};
const form = (o: any = {}) => ({ prize_name: "iPhone", reel_url: "https://www.instagram.com/reel/ABC123/", winners_count: 2,
  mentions_required: 1, req_follow: true, timezone: "Asia/Damascus", start_date: "2030-01-10", start_time: "18:00",
  end_date: "2030-01-20", end_time: "21:30", ...o });
const shift = (id: number, start: string, end: string) =>
  sql.unsafe(`UPDATE contests SET starts_at = now() + interval '${start}', ends_at = now() + interval '${end}' WHERE id = ${id}`);

try {
  console.log("Auth & security");
  check("protected without token → 401", (await call("/api/dashboard")).status === 401);
  check("wrong setup key → 403", (await call("/api/setup", { setup_key: "nope", email: "a@b.co", password: "1234567890" })).status === 403);
  let r = await call("/api/setup", { setup_key: "test-setup-key-123", email: "a@b.co", password: "1234567890" });
  check("owner setup", r.status === 200 && r.j.token, r); token = r.j.token;
  check("second owner refused", (await call("/api/setup", { setup_key: "test-setup-key-123", email: "x@b.co", password: "1234567890" })).j.error === "already_setup");
  check("wrong password → 401", (await call("/api/login", { email: "a@b.co", password: "bad" })).status === 401);
  const [u] = await sql`SELECT password_hash FROM users`;
  check("password stored as argon2 hash", u.password_hash.startsWith("$argon2"));
  const [se] = await sql`SELECT token_hash FROM sessions LIMIT 1`;
  check("session token stored hashed", se.token_hash !== token);

  console.log("Instagram OAuth");
  r = await call("/api/instagram/connect", {});
  const url = new URL(r.j.url);
  check("official scopes requested", url.searchParams.get("scope") === "instagram_business_basic,instagram_business_manage_comments", r);
  check("forged state refused", (await fetch(S + "/oauth/callback?code=x&state=forged")).status === 400);
  check("valid callback connects", (await fetch(S + "/oauth/callback?code=x&state=" + url.searchParams.get("state"))).status === 200);
  check("state is single-use", (await fetch(S + "/oauth/callback?code=x&state=" + url.searchParams.get("state"))).status === 400);
  const [ig] = await sql`SELECT token_enc FROM ig_accounts`;
  check("access token encrypted at rest", !ig.token_enc.includes("LONG_SECRET"));
  r = await call("/api/instagram");
  check("token never returned to the app", r.j.account.username === "shop_owner" && !JSON.stringify(r.j).includes("LONG_SECRET"));

  console.log("Contests & time");
  check("bad reel link refused", (await call("/api/contests", form({ reel_url: "https://evil.com/reel/x" }))).j.error === "invalid_reel_url");
  check("end before start refused", (await call("/api/contests", form({ end_date: "2030-01-01" }))).j.error === "end_before_start");
  check("bad timezone refused", (await call("/api/contests", form({ timezone: "Mars/Base" }))).j.error === "invalid_timezone");
  r = await call("/api/contests", form());
  check("contest created, scheduled", r.j.status === "scheduled", r);
  check("Damascus 18:00 = 15:00 UTC", r.j.starts_at === "2030-01-10T15:00:00.000Z", r.j.starts_at);
  const ny = await call("/api/contests", form({ timezone: "America/New_York", start_date: "2030-07-10" , end_date: "2030-07-20"}));
  check("New York summer time (DST)", ny.j.starts_at === "2030-07-10T22:00:00.000Z", ny.j.starts_at);
  const id = r.j.id, P = `/api/contests/${id}`;
  check("edit while scheduled", (await call(P, form({ prize_name: "iPhone 17" }), "PUT")).j.prize_name === "iPhone 17");
  check("manual add before start refused", (await call(P + "/participants", { username: "early" })).j.error === "contest_not_started");
  check("sync before start refused", (await call(P + "/sync", {})).j.error === "contest_not_started");
  check("draw before start refused", (await call(P + "/draw", { expected_round: 1 })).j.error === "contest_not_ended");

  console.log("Participants");
  await shift(id, "-2 hours", "1 hour");
  check("becomes active automatically", (await call(P)).j.status === "active");
  check("edit after start refused", (await call(P, form(), "PUT")).j.error === "contest_locked");
  const at = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  comments = [
    { id: "1", username: "sara", text: "@noor me!", timestamp: at(-60) },
    { id: "2", username: "sara", text: "again @noor", timestamp: at(-50) },
    { id: "3", username: "ali", text: "no mention", timestamp: at(-45) },
    { id: "4", username: "ali", text: "ok @omar", timestamp: at(-40) },
    { id: "5", username: "lana", text: "@lana self only", timestamp: at(-35) },
    { id: "6", username: "too_early", text: "@x hi", timestamp: at(-300) },
    { id: "7", username: "shop_owner", text: "@x good luck", timestamp: at(-30) },
    { id: "8", username: "rojin", text: "@dilan", timestamp: at(-20) },
  ];
  r = await call(P + "/sync", {});
  check("comments fetched across all pages", r.j.fetched === 8, r);
  let list = (await call(P + "/participants")).j as any[];
  const of = (n: string) => list.filter((x) => x.username === n);
  check("one entry per user", of("sara").length === 1);
  check("later valid comment replaces auto-rejection", of("ali")[0]?.status === "pending");
  check("self-mention does not count", of("lana")[0]?.reason === "auto:mentions");
  check("comment before start ignored", of("too_early").length === 0);
  check("owner's own comment ignored", of("shop_owner").length === 0);
  check("follow required → pending manual review", of("rojin")[0]?.status === "pending");
  await call(P + "/sync", {});
  check("re-sync is idempotent", (await call(P + "/participants")).j.length === list.length);
  check("manual add while active", (await call(P + "/participants", { username: "@Heja" })).status === 200);
  check("manual duplicate refused", (await call(P + "/participants", { username: "heja" })).j.error === "duplicate_participant");
  check("exclude needs a reason", (await call(P + "/review", { id: of("rojin")[0].id, status: "excluded" })).j.error === "reason_required");
  await call(P + "/review", { id: of("rojin")[0].id, status: "excluded", reason: "does not follow" });
  list = (await call(P + "/participants")).j;
  check("exclusion reason saved", of("rojin")[0].reason === "does not follow");
  await call(P + "/sync", {});
  list = (await call(P + "/participants")).j;
  check("sync never overrides a manual exclusion", of("rojin")[0].status === "excluded");

  console.log("Closing & draw");
  check("draw while active refused", (await call(P + "/draw", { expected_round: 1 })).j.error === "contest_not_ended");
  await shift(id, "-3 hours", "-10 minutes");
  await sql`UPDATE contests SET last_sync_at = now() - interval '2 hours' WHERE id = ${id}`;
  check("closes automatically at end time", (await call(P)).j.status === "ended");
  check("manual add after end refused", (await call(P + "/participants", { username: "late" })).j.error === "contest_ended");
  check("draw requires a sync after the end", (await call(P + "/draw", { expected_round: 1 })).j.error === "sync_required");
  comments.push({ id: "9", username: "latecomer", text: "@a", timestamp: at(-1) });
  await call(P + "/sync", {});
  list = (await call(P + "/participants")).j;
  check("comment after end ignored", of("latecomer").length === 0);
  check("draw blocked while reviews pending", (await call(P + "/draw", { expected_round: 1 })).j.error === "pending_review");
  check("approve all pending", (await call(P + "/review", { status: "eligible", all_pending: true })).j.updated === 3);
  const both = await Promise.all([call(P + "/draw", { expected_round: 1 }), call(P + "/draw", { expected_round: 1 })]);
  check("double tap produces exactly one draw", both.filter((x) => x.status === 200).length === 1, both);
  const win = both.find((x) => x.status === 200)!.j;
  check("2 distinct winners", new Set(win.winners).size === 2);
  check("winners are eligible only", win.winners.every((w: string) => ["sara", "ali", "heja"].includes(w)), win);
  check("sync after draw refused", (await call(P + "/sync", {})).j.error === "already_drawn");
  check("cancel after draw refused", (await call(P + "/cancel", {})).j.error === "already_drawn");
  check("redraw needs a reason", (await call(P + "/draw", { expected_round: 2 })).j.error === "reason_required");
  check("redraw: not enough new people for 2 winners", (await call(P + "/draw", { expected_round: 2, reason: "no reply" })).j.error === "not_enough_participants");
  r = await call(P + "/draw", { expected_round: 2, reason: "no reply", exclude_previous: false });
  check("redraw with reason", r.j.round === 2, r);
  r = await call(P);
  check("previous result preserved", r.j.draws.length === 2 && JSON.stringify(r.j.draws[1].winners) === JSON.stringify(win.winners), r);
  const rows = await sql`SELECT hash, prev_hash FROM draws ORDER BY round`;
  check("draws are hash-chained", rows[1].prev_hash === rows[0].hash);
  let blocked = false;
  try { await sql`UPDATE draws SET winners = '["cheater"]'`; } catch { blocked = true; }
  check("DB refuses editing a draw result", blocked);
  blocked = false;
  try { await sql`DELETE FROM audit_log`; } catch { blocked = true; }
  check("DB refuses deleting the audit log", blocked);

  console.log("Cancel, dashboard, account");
  r = await call(`/api/contests/${ny.j.id}/cancel`, {});
  check("cancel a contest", r.j.status === "cancelled");
  await shift(ny.j.id, "-3 hours", "-1 hour");
  check("cancelled contest cannot be drawn", (await call(`/api/contests/${ny.j.id}/draw`, { expected_round: 1 })).j.error === "contest_cancelled");
  r = await call("/api/dashboard");
  check("dashboard counts", r.j.active === 0 && r.j.ended === 1 && r.j.participants === 5, r.j);
  check("winners history", (await call("/api/winners")).j.length === 2);
  check("audit log records draws", (await call("/api/audit")).j.some((a: any) => a.action === "redraw"));
  const old = token;
  r = await call("/api/password", { current: "1234567890", next: "abcdefghijk" });
  token = old;
  check("password change revokes old sessions", (await call("/api/dashboard")).status === 401);
  token = r.j.token;
  check("logout", (await call("/api/logout", {})).status === 200 && (await call("/api/dashboard")).status === 401);
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await call("/api/login", { email: "a@b.co", password: "bad" })).status;
  check("brute-force login rate limited", last === 429);

  console.log("Fairness (100k selections, same RNG as the draw)");
  const { randomInt } = await import("node:crypto");
  const c = [0, 0, 0, 0, 0];
  for (let i = 0; i < 100_000; i++) c[randomInt(5)]++;
  check("each of 5 entries wins 20% ± 1%", c.every((n) => Math.abs(n - 20000) < 1000), c);
} finally { srv.kill(); stub.stop(); }
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
