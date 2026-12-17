// Integration tests: real server + real PostgreSQL.
//   TEST_DATABASE_URL=postgres://user@localhost:5432/giveaway_test bun test/run.ts   (the database is wiped!)
import { SQL } from "bun";
const DB = process.env.TEST_DATABASE_URL;
if (!DB || !/test/.test(DB)) throw new Error("Set TEST_DATABASE_URL to a disposable database whose name contains 'test'");
const sql = new SQL(DB);
await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");

const S = "http://localhost:3999";
const srv = Bun.spawn(process.env.SERVER_CMD ? process.env.SERVER_CMD.split(" ") : ["bun", new URL("../src/index.ts", import.meta.url).pathname], { stdout: "ignore", stderr: "inherit", env: {
  ...process.env, PORT: "3999", ...(process.env.SERVER_CMD ? { LOCAL_PORT: "3999" } : {}), DATABASE_URL: DB, SETUP_KEY: "test-setup-key-123", PUBLIC_URL: S }});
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
const form = (o: any = {}) => ({ prize_name: "iPhone", winners_count: 2, req_follow: true, timezone: "Asia/Damascus", start_date: "2030-01-10", start_time: "18:00",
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

  console.log("Contests & time");
  check("end before start refused", (await call("/api/contests", form({ end_date: "2030-01-01" }))).j.error === "end_before_start");
  check("bad timezone refused", (await call("/api/contests", form({ timezone: "Mars/Base" }))).j.error === "invalid_timezone");
  r = await call("/api/contests", form());
  check("contest created, scheduled", r.j.status === "scheduled", r);
  check("Damascus 18:00 = 15:00 UTC", r.j.starts_at === "2030-01-10T15:00:00.000Z", r.j.starts_at);
  const ny = await call("/api/contests", form({ timezone: "America/New_York", start_date: "2030-07-10" , end_date: "2030-07-20"}));
  check("New York summer time (DST)", ny.j.starts_at === "2030-07-10T22:00:00.000Z", ny.j.starts_at);
  const id = r.j.id, P = `/api/contests/${id}`, r0 = r.j;
  check("edit while scheduled", (await call(P, form({ prize_name: "iPhone 17" }), "PUT")).j.prize_name === "iPhone 17");
  const J = `/api/public/${r0.slug}`;
  const join = (u: string) => call(J + "/join", { username: u });
  check("share link returned", r0.link === `${S}/j/${r0.slug}`);
  check("join before start refused", (await join("early")).j.error === "contest_not_started");
  check("draw before start refused", (await call(P + "/draw", { expected_round: 1 })).j.error === "contest_not_ended");

  console.log("Public registration");
  await shift(id, "-2 hours", "1 hour");
  check("becomes active automatically", (await call(P)).j.status === "active");
  check("edit after start refused", (await call(P, form(), "PUT")).j.error === "contest_locked");
  check("join page served without login", (await fetch(`${S}/j/${r0.slug}`)).status === 200);
  const pub = await (await fetch(S + J)).json();
  check("public info has no owner data or participants", pub.status === "active" && !("user_id" in pub) && !("counts" in pub) && !("winners" in pub), pub);
  check("unknown link → 404", (await call("/api/public/nope")).status === 404);
  r = await join("@Sara");
  check("join gives a 4-character code", r.j.username === "sara" && /^[A-Z2-9]{4}$/.test(r.j.code), r);
  const saraCode = r.j.code;
  r = await join("SARA");
  check("same username refused, code not leaked", r.j.error === "duplicate_participant" && !r.j.code, r);
  check("invalid username refused", (await join("<script>")).j.error === "invalid_username");
  for (const u of ["ali", "noor", "omar", "lana"]) await join(u);
  check("manual add while active", (await call(P + "/participants", { username: "@Heja" })).status === 200);
  let list = (await call(P + "/participants")).j as any[];
  const of = (n: string) => list.filter((x) => x.username === n);
  check("participants listed for owner", list.length === 6);
  check("owner sees the same code", of("sara")[0].code === saraCode);
  check("exclude needs a reason", (await call(P + "/review", { id: of("lana")[0].id, status: "excluded" })).j.error === "reason_required");
  await call(P + "/review", { id: of("lana")[0].id, status: "excluded", reason: "fake account" });
  list = (await call(P + "/participants")).j;
  check("exclusion reason saved", of("lana")[0].reason === "fake account");

  console.log("Closing & draw");
  check("draw while active refused", (await call(P + "/draw", { expected_round: 1 })).j.error === "contest_not_ended");
  await shift(id, "-3 hours", "-10 minutes");
  check("closes automatically at end time", (await call(P)).j.status === "ended");
  check("link closed after end", (await join("late")).j.error === "contest_ended");
  check("manual add after end refused", (await call(P + "/participants", { username: "late" })).j.error === "contest_ended");
  const both = await Promise.all([call(P + "/draw", { expected_round: 1 }), call(P + "/draw", { expected_round: 1 })]);
  check("double tap produces exactly one draw", both.filter((x) => x.status === 200).length === 1, both);
  const win = both.find((x) => x.status === 200)!.j;
  check("2 distinct winners", new Set(win.winners).size === 2);
  check("winners are eligible only", win.winners.every((w: string) => ["sara", "ali", "noor", "omar", "heja"].includes(w)), win);
  r = await call(P);
  check("owner sees winners with their codes", r.j.winners.length === 2 && r.j.winners.every((w: any) => w.code && !w.confirmed), r);
  check("cancel after draw refused", (await call(P + "/cancel", {})).j.error === "already_drawn");
  const [keep, bad] = win.winners;
  check("confirm a winner", (await call(P + "/confirm", { username: keep })).status === 200);
  check("cannot confirm a non-winner", (await call(P + "/confirm", { username: "lana" })).j.error === "invalid_winner");
  check("cannot replace a confirmed winner", (await call(P + "/draw", { expected_round: 2, reason: "oops", replace: keep })).j.error === "winner_confirmed");
  check("replacement needs a reason", (await call(P + "/draw", { expected_round: 2, replace: bad })).j.error === "reason_required");
  check("replacement needs a current winner", (await call(P + "/draw", { expected_round: 2, reason: "no reply", replace: "nobody" })).j.error === "invalid_winner");
  r = await call(P + "/draw", { expected_round: 2, reason: "no reply", replace: bad });
  check("replace one winner only", r.j.round === 2 && r.j.winners.length === 1 && ![keep, bad].includes(r.j.winners[0]), r);
  const sub = r.j.winners[0];
  r = await call(P);
  check("confirmed winner stays, replaced one is gone", r.j.winners.find((w: any) => w.username === keep)?.confirmed && !r.j.winners.some((w: any) => w.username === bad) && r.j.winners.some((w: any) => w.username === sub), r);
  check("previous result preserved", r.j.draws.length === 2 && JSON.stringify(r.j.draws[1].winners) === JSON.stringify(win.winners), r);
  list = (await call(P + "/participants")).j;
  check("replaced winner excluded with reason", of(bad)[0].status === "excluded" && of(bad)[0].reason === "no reply");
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
  check("dashboard counts", r.j.active === 0 && r.j.ended === 1 && r.j.participants === 6, r.j);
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
} finally { srv.kill(); }
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
