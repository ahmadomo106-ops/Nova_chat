import * as SecureStore from "expo-secure-store";

let base = "";
let token = "";
let onUnauthorized = () => {};

export const api = {
  async load() {
    base = (await SecureStore.getItemAsync("server")) ?? "";
    token = (await SecureStore.getItemAsync("token")) ?? "";
    return { base, token };
  },
  async setServer(url: string) {
    let u = url.trim().replace(/\/+$/, "");
    if (u && !/^https?:\/\//i.test(u)) u = "https://" + u;
    base = u;
    await SecureStore.setItemAsync("server", u);
  },
  async setToken(t: string) {
    token = t;
    if (t) await SecureStore.setItemAsync("token", t);
    else await SecureStore.deleteItemAsync("token");
  },
  server: () => base,
  onUnauthorized(fn: () => void) { onUnauthorized = fn; },
  async call<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
    let r: Response;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 90000);
    try {
      r = await fetch(base + path, {
        method: method ?? (body !== undefined ? "POST" : "GET"),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
    } catch {
      throw { code: "network_error" };
    } finally {
      clearTimeout(timer);
    }
    const j: any = await r.json().catch(() => null);
    if (!r.ok || j === null) {
      if (r.status === 401 && j?.error === "unauthorized") onUnauthorized();
      throw { code: j?.error ?? "server_error", detail: j?.detail };
    }
    return j as T;
  },
};
