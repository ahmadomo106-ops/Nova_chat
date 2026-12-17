import { handler } from "./bun-shim.mjs";
import schema from "../src/schema.sql";
import page from "../src/join.html";
globalThis.__FILES = { "schema.sql": schema, "join.html": page };
let ready;
async function fetchHandler(req) {
  ready ??= import("../src/index.ts").catch((e) => { ready = undefined; throw e; });
  await ready;
  return handler(req, { requestIP: () => null });
}
export default { fetch: fetchHandler };

// Local run for the integration tests.
if (process.env.LOCAL_PORT) {
  const http = await import("node:http");
  http.createServer(async (rq, rs) => {
    const chunks = [];
    for await (const c of rq) chunks.push(c);
    const res = await fetchHandler(new Request(`http://localhost:${process.env.LOCAL_PORT}${rq.url}`, {
      method: rq.method, headers: rq.headers, body: ["GET", "HEAD"].includes(rq.method) ? undefined : Buffer.concat(chunks) }));
    rs.writeHead(res.status, Object.fromEntries(res.headers));
    rs.end(Buffer.from(await res.arrayBuffer()));
  }).listen(process.env.LOCAL_PORT);
}
