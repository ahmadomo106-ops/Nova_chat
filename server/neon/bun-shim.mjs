// Lets src/index.ts (written for Bun) run unchanged on Node 24 / Neon Functions, backed by `pg`.
import pg from "pg";
import { argon2Sync, randomBytes, timingSafeEqual } from "node:crypto";

const HELPER = Symbol("helper");
const param = (v) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
function build(strings, values) {
  let text = strings[0];
  const params = [];
  const add = (v) => "$" + params.push(param(v));
  values.forEach((v, i) => {
    if (v && v[HELPER]) {
      const e = Object.entries(v[HELPER]).filter(([, x]) => x !== undefined);
      text += /SET\s*$/i.test(text)
        ? e.map(([k, x]) => `"${k}" = ${add(x)}`).join(", ")
        : `(${e.map(([k]) => `"${k}"`).join(", ")}) VALUES (${e.map(([, x]) => add(x)).join(", ")})`;
    } else text += add(v);
    text += strings[i + 1];
  });
  return { text, values: params };
}
const tag = (runner) => (first, ...values) =>
  Array.isArray(first) && first.raw ? runner.query(build(first, values)).then((r) => r.rows) : { [HELPER]: first };

export function SQL(url) {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  pool.on("error", (e) => console.error("idle pg client:", e.message));
  const sql = tag(pool);
  sql.begin = async (fn) => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(tag(c));
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { c.release(); }
  };
  // Only used for the schema: several isolates may boot at once.
  sql.unsafe = (text) => sql.begin(async (tx) => { await tx`SELECT pg_advisory_xact_lock(7421001)`; return tx(Object.assign([text], { raw: [text] })); });
  return sql;
}

const A = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const hashWith = (password, nonce) => argon2Sync("argon2id", { ...A, message: password, nonce });
export let handler;
globalThis.Bun = {
  file: (url) => ({ text: async () => globalThis.__FILES[String(url).split("/").pop()] }),
  password: {
    hash: async (p) => { const n = randomBytes(16); return `$argon2id$node$${n.toString("base64url")}$${hashWith(p, n).toString("base64url")}`; },
    verify: async (p, stored) => { const [, , , n, h] = stored.split("$"); return timingSafeEqual(hashWith(p, Buffer.from(n, "base64url")), Buffer.from(h, "base64url")); },
  },
  serve: (opts) => { handler = opts.fetch; return { port: "neon" }; },
};
