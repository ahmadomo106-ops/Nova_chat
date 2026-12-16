import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Image, Pressable, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as WebBrowser from "expo-web-browser";
import { api } from "./api";
import { LANGS } from "./i18n";
import { Confirm, DateTimeField, DT, ZoneField } from "./picker";
import { Btn, Card, Field, fmtDate, ltr, Header, Toggle, Txt, useApp, useDir } from "./ui";
import { Wheel } from "./wheel";

function useLoad<T>(path: string): [T | null, () => Promise<void>] {
  const { toast } = useApp();
  const [data, setData] = useState<T | null>(null);
  const reload = useCallback(async () => {
    try { setData(await api.call<T>(path)); } catch (e) { toast(e); }
  }, [path, toast]);
  useEffect(() => { reload(); }, [reload]);
  return [data, reload];
}

export function AuthScreen() {
  const { t, c, reset, toast, lang, setLang } = useApp();
  const d = useDir();
  const [server, setServer] = useState(api.server());
  const [health, setHealth] = useState<any>(null);
  const [f, setF] = useState({ email: "", password: "", setup_key: "" });
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(e); }
    setBusy(false);
  };
  const connect = () => run(async () => {
    await api.setServer(server);
    const h = await api.call("/api/health");
    if (h.app !== "instagram-giveaway-manager") throw { code: "network_error" };
    setHealth(h);
  });
  const submit = () => run(async () => {
    const r = await api.call(health.needs_setup ? "/api/setup" : "/api/login", f);
    await api.setToken(r.token);
    reset({ name: "home" });
  });
  return (
    <View style={{ gap: 14, paddingTop: 30 }}>
      <Txt center size={54} color={c.gold}>♛</Txt>
      <Txt center size={25} bold>Instagram Giveaway Manager</Txt>
      {!health ? (
        <>
          <Field label={t("server")} ltr value={server} onChangeText={setServer} placeholder="https://..." keyboardType="url" testID="server" />
          <Btn title={t("connect")} busy={busy} onPress={connect} testID="connect" />
        </>
      ) : (
        <>
          {health.needs_setup && <Field label={t("setup_key")} ltr secureTextEntry value={f.setup_key} onChangeText={(v: string) => setF({ ...f, setup_key: v })} testID="setup_key" />}
          <Field label={t("email")} ltr value={f.email} onChangeText={(v: string) => setF({ ...f, email: v })} keyboardType="email-address" testID="email" />
          <Field label={t("password")} ltr secureTextEntry value={f.password} onChangeText={(v: string) => setF({ ...f, password: v })} testID="password" />
          <Btn kind="gold" title={t(health.needs_setup ? "create_owner" : "login")} busy={busy} onPress={submit} testID="submit" />
          <Btn kind="ghost" title={t("change_server")} onPress={() => setHealth(null)} />
        </>
      )}
      <View style={{ flexDirection: d.row, flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 18 }}>
        {LANGS.map((l) => (
          <Pressable key={l.id} onPress={() => setLang(l.id)} style={{ padding: 9, borderRadius: 12, borderWidth: 1, borderColor: l.id === lang ? c.gold : c.border }}>
            <Txt size={13} center color={l.id === lang ? c.gold : c.muted}>{l.name}</Txt>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const statusColor: Record<string, string> = { scheduled: "#3f7ee8", active: "#1ca36a", ended: "#8b3dff", cancelled: "#c92a3b" };
function Badge({ status }: { status: string }) {
  const { t } = useApp();
  const d = useDir();
  return (
    <View style={{ flexDirection: d.row }}>
      <View style={{ backgroundColor: statusColor[status], borderRadius: 99, paddingHorizontal: 10, paddingVertical: 3 }}>
        <Txt size={12} color="#fff" center>{t("st_" + status)}</Txt>
      </View>
    </View>
  );
}

export function HomeScreen() {
  const { t, c, go } = useApp();
  const d = useDir();
  const [data, reload] = useLoad<any>("/api/dashboard");
  useEffect(() => { const i = setInterval(reload, 30000); return () => clearInterval(i); }, [reload]);
  return (
    <>
      <View style={{ flexDirection: d.row, justifyContent: "space-between", alignItems: "center" }}>
        <Txt size={24} bold>{t("home")}</Txt>
        <Txt size={28} color={c.gold}>♛</Txt>
      </View>
      <View style={{ flexDirection: d.row, gap: 10 }}>
        {[["active_count", data?.active], ["ended_count", data?.ended], ["participants", data?.participants]].map(([k, v]) => (
          <Card key={k} style={{ flex: 1, alignItems: "center", paddingHorizontal: 6 }}>
            <Txt size={28} bold color={c.gold} center>{v ?? "–"}</Txt>
            <Txt size={11} color={c.muted} center>{t(k)}</Txt>
          </Card>
        ))}
      </View>
      <Btn kind="gold" title={"＋  " + t("new_contest")} onPress={() => go({ name: "form" })} testID="new-contest" />
      {data?.contests.length === 0 && <Txt center color={c.muted}>{t("no_contests")}</Txt>}
      {data?.contests.map((x: any) => (
        <Card key={x.id} onPress={() => go({ name: "contest", id: x.id })}>
          <Txt bold size={17}>{"🎁  " + x.prize_name}</Txt>
          <Badge status={x.status} />
          <Txt size={12} color={c.muted}>{t("end") + ": " + fmtDate(x.ends_at)}</Txt>
        </Card>
      ))}
    </>
  );
}

export function FormScreen({ id }: { id?: number }) {
  const { t, c, back, toast } = useApp();
  const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const [start, setStart] = useState<DT>({ date: tomorrow(), time: "18:00" });
  const [end, setEnd] = useState<DT>({ date: new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10), time: "21:00" });
  const [f, setF] = useState<any>({ reel_url: "", prize_name: "", description: "", winners_count: "1", mentions_required: "1",
    req_follow: true, req_like: true, req_comment: true, allow_multiple_entries: false, allow_repeat_winner: false,
    timezone: "Asia/Damascus", prize_image: null });
  const [ready, setReady] = useState(!id);
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (v: any) => setF((o: any) => ({ ...o, [k]: v }));
  useEffect(() => {
    if (!id) return;
    api.call(`/api/contests/${id}`).then((x) => {
      const split = (iso: string): DT => {
        const p: any = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: x.timezone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
          .formatToParts(new Date(iso)).map((q) => [q.type, q.value]));
        return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}` };
      };
      setStart(split(x.starts_at)); setEnd(split(x.ends_at));
      setF({ ...x, winners_count: String(x.winners_count), mentions_required: String(x.mentions_required) });
      setReady(true);
    }, toast);
  }, [id, toast]);
  const pick = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.5, base64: true });
    const a = r.canceled ? null : r.assets[0];
    if (a?.base64) set("prize_image")(`data:${a.mimeType ?? "image/jpeg"};base64,${a.base64}`);
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.call(id ? `/api/contests/${id}` : "/api/contests",
        { ...f, start_date: start.date, start_time: start.time, end_date: end.date, end_time: end.time }, id ? "PUT" : "POST");
      back();
    } catch (e) { toast(e); setBusy(false); }
  };
  if (!ready) return <Header title={t("edit")} />;
  return (
    <>
      <Header title={t(id ? "edit" : "new_contest")} />
      <Field label={t("prize_name")} value={f.prize_name} onChangeText={set("prize_name")} autoCapitalize="sentences" testID="prize_name" />
      <Field label={t("reel_url")} ltr value={f.reel_url} onChangeText={set("reel_url")} placeholder="https://www.instagram.com/reel/..." keyboardType="url" testID="reel_url" />
      {f.prize_image ? <Image source={{ uri: f.prize_image }} style={{ width: "100%", height: 180, borderRadius: 18 }} resizeMode="cover" /> : null}
      <Btn kind="ghost" title={t("prize_image")} onPress={pick} />
      <Field label={t("description")} value={f.description} onChangeText={set("description")} multiline autoCapitalize="sentences" />
      <Field label={t("winners_count")} value={f.winners_count} onChangeText={set("winners_count")} keyboardType="number-pad" testID="winners_count" />
      <Card>
        <Txt bold color={c.gold}>{t("conditions")}</Txt>
        <Toggle label={t("c_follow")} badge={t("manual_check")} value={f.req_follow} onChange={set("req_follow")} />
        <Toggle label={t("c_like")} badge={t("manual_check")} value={f.req_like} onChange={set("req_like")} />
        <Toggle label={t("c_comment")} badge={t("auto_check")} value={true} onChange={() => {}} />
        <Field label={`${t("c_mentions")} · ${t("auto_check")}`} value={f.mentions_required} onChangeText={set("mentions_required")} keyboardType="number-pad" />
        <Txt size={12} color={c.muted}>{t("meta_note")}</Txt>
        <Toggle label={t("multiple_entries")} value={f.allow_multiple_entries} onChange={set("allow_multiple_entries")} />
        <Toggle label={t("repeat_winner")} value={f.allow_repeat_winner} onChange={set("allow_repeat_winner")} />
      </Card>
      <DateTimeField label={t("start")} value={start} onChange={setStart} />
      <DateTimeField label={t("end")} value={end} onChange={setEnd} />
      <ZoneField value={f.timezone} onChange={set("timezone")} />
      <Btn kind="gold" title={t("save")} busy={busy} onPress={save} testID="save" />
    </>
  );
}

function Countdown({ target, offset, label, onZero }: { target: string; offset: number; label: string; onZero: () => void }) {
  const { t, c } = useApp();
  const d = useDir();
  const [, tick] = useState(0);
  const fired = useRef(false);
  const left = Math.max(0, Math.floor((+new Date(target) - (Date.now() + offset)) / 1000));
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, []);
  useEffect(() => { if (left === 0 && !fired.current) { fired.current = true; setTimeout(onZero, 1200); } });
  const units: [string, number][] = [["days", Math.floor(left / 86400)], ["hours", Math.floor(left / 3600) % 24], ["minutes", Math.floor(left / 60) % 60], ["seconds", left % 60]];
  return (
    <Card>
      <Txt center color={c.muted}>{label}</Txt>
      <View style={{ flexDirection: d.row, gap: 8 }}>
        {units.map(([k, v]) => (
          <View key={k} style={{ flex: 1, alignItems: "center", backgroundColor: c.bg, borderRadius: 14, paddingVertical: 10, borderWidth: 1, borderColor: c.border }}>
            <Txt size={26} bold color={c.gold} center>{String(v).padStart(2, "0")}</Txt>
            <Txt size={10} color={c.muted} center>{t(k)}</Txt>
          </View>
        ))}
      </View>
    </Card>
  );
}

export function ContestScreen({ id }: { id: number }) {
  const { t, c, go, toast } = useApp();
  const [x, reload] = useLoad<any>(`/api/contests/${id}`);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const offset = React.useMemo(() => (x ? +new Date(x.server_now) - Date.now() : 0), [x]);
  if (!x) return <Header title="…" />;
  const act = async (path: string, ok?: string) => {
    setBusy(true);
    try { await api.call(`/api/contests/${id}/${path}`, {}); if (ok) toast({ code: ok }); await reload(); } catch (e) { toast(e); }
    setBusy(false);
  };
  const drawn = x.draws.length > 0;
  return (
    <>
      <Header title={x.prize_name} />
      <Badge status={x.status} />
      {x.prize_image ? <Image source={{ uri: x.prize_image }} style={{ width: "100%", height: 200, borderRadius: 18 }} resizeMode="cover" /> : null}
      {x.status === "scheduled" && <Countdown key="s" target={x.starts_at} offset={offset} label={t("starts_in")} onZero={reload} />}
      {x.status === "active" && <Countdown key="e" target={x.ends_at} offset={offset} label={t("ends_in")} onZero={reload} />}
      {x.status === "ended" && <Card><Txt center color={c.gold}>{t("contest_ended")}</Txt></Card>}
      <Card>
        {x.description ? <Txt>{x.description}</Txt> : null}
        <Txt size={13} color={c.muted}>{`${t("start")}: ${fmtDate(x.starts_at, x.timezone)}`}</Txt>
        <Txt size={13} color={c.muted}>{`${t("end")}: ${fmtDate(x.ends_at, x.timezone)}`}</Txt>
        <Txt size={13} color={c.muted}>{`${t("timezone")}: ${x.timezone}`}</Txt>
        <Txt size={13} color={c.muted}>{`${t("winners_count")}: ${x.winners_count}`}</Txt>
        {x.req_follow && <Txt size={13}>{`• ${t("c_follow")} (${t("manual_check")})`}</Txt>}
        {x.req_like && <Txt size={13}>{`• ${t("c_like")} (${t("manual_check")})`}</Txt>}
        <Txt size={13}>{`• ${t("c_comment")} (${t("auto_check")})`}</Txt>
        {x.mentions_required > 0 && <Txt size={13}>{`• ${t("c_mentions")}: ${x.mentions_required} (${t("auto_check")})`}</Txt>}
      </Card>
      <Card onPress={() => go({ name: "participants", id })}>
        <Txt bold>{`👥  ${t("participants")}: ${x.counts.total}`}</Txt>
        <Txt size={13} color={c.muted}>{`${t("eligible")}: ${x.counts.eligible}  ·  ${t("pending")}: ${x.counts.pending}  ·  ${t("excluded")}: ${x.counts.excluded}`}</Txt>
      </Card>
      {!drawn && x.reel_url && ["active", "ended"].includes(x.status) && <Btn title={t("sync")} busy={busy} onPress={() => act("sync", "synced")} />}
      {x.status === "ended" && <Btn kind="gold" title={t(drawn ? "redraw" : "draw")} onPress={() => go({ name: "draw", id })} testID="open-draw" />}
      {x.status === "scheduled" && <Btn kind="ghost" title={t("edit")} onPress={() => go({ name: "form", id })} />}
      {!drawn && x.status !== "cancelled" && <Btn kind="danger" title={t("cancel_contest")} onPress={() => setAsk(true)} />}
      {drawn && <Txt bold color={c.gold}>{t("history")}</Txt>}
      {x.draws.map((dr: any) => <DrawCard key={dr.round} d={dr} />)}
      <Confirm visible={ask} message={t("cancel_confirm")} onNo={() => setAsk(false)} onYes={() => { setAsk(false); act("cancel"); }} />
    </>
  );
}

function DrawCard({ d, title }: { d: any; title?: string }) {
  const { t, c } = useApp();
  return (
    <Card>
      {title ? <Txt bold size={16}>{"🎁  " + title}</Txt> : null}
      <Txt size={12} color={c.muted}>{`${t("round")} ${d.round}  ·  ${fmtDate(d.drawn_at)}`}</Txt>
      {d.winners.map((w: string, i: number) => <Txt key={i} bold color={c.gold}>{`🏆  ${ltr("@" + w)}`}</Txt>)}
      {d.reason ? <Txt size={12} color={c.muted}>{`${t("reason")}: ${d.reason}`}</Txt> : null}
    </Card>
  );
}

export function ParticipantsScreen({ id }: { id: number }) {
  const { t, c, toast } = useApp();
  const d = useDir();
  const [list, reload] = useLoad<any[]>(`/api/contests/${id}/participants`);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [excluding, setExcluding] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [ask, setAsk] = useState(false);
  const [limit, setLimit] = useState(100);
  const send = async (path: string, body: any) => {
    try { await api.call(`/api/contests/${id}/${path}`, body); setName(""); setExcluding(null); setReason(""); await reload(); } catch (e) { toast(e); }
  };
  const rows = (list ?? []).filter((p) => (filter === "all" || p.status === filter) && p.username.includes(q.toLowerCase()));
  return (
    <>
      <Header title={`${t("participants")} (${list?.length ?? "…"})`} />
      <Field placeholder={t("username")} ltr value={name} onChangeText={setName} />
      <Btn title={t("add_manual")} disabled={!name.trim()} onPress={() => send("participants", { username: name })} />
      <Field placeholder={t("search")} value={q} onChangeText={setQ} />
      <View style={{ flexDirection: d.row, flexWrap: "wrap", gap: 8 }}>
        {["all", "pending", "eligible", "excluded"].map((k) => (
          <Pressable key={k} onPress={() => setFilter(k)} style={{ paddingVertical: 7, paddingHorizontal: 12, borderRadius: 99, borderWidth: 1, borderColor: k === filter ? c.gold : c.border }}>
            <Txt size={12} color={k === filter ? c.gold : c.muted}>{t(k)}</Txt>
          </Pressable>
        ))}
      </View>
      {list?.some((p) => p.status === "pending") && <Btn kind="gold" title={t("approve_all")} onPress={() => setAsk(true)} testID="approve-all" />}
      {rows.slice(0, limit).map((p) => (
        <Card key={p.id}>
          <Txt bold>{ltr("@" + p.username)}</Txt>
          {p.comment_text ? <Txt size={13} color={c.muted}>{"\u2068" + p.comment_text + "\u2069"}</Txt> : null}
          <Txt size={12} color={p.status === "excluded" ? c.danger : p.status === "pending" ? c.gold : "#1ca36a"}>
            {t(p.status) + (p.reason ? " — " + (p.reason.startsWith("auto:") ? t(p.reason) : p.reason) : "")}
          </Txt>
          {excluding === p.id ? (
            <>
              <Field placeholder={t("reason")} value={reason} onChangeText={setReason} />
              <Btn kind="danger" title={t("confirm")} onPress={() => send("review", { id: p.id, status: "excluded", reason })} />
            </>
          ) : (
            <View style={{ flexDirection: d.row, gap: 8 }}>
              {p.status !== "eligible" && <View style={{ flex: 1 }}><Btn title={t("approve")} onPress={() => send("review", { id: p.id, status: "eligible" })} /></View>}
              {p.status !== "excluded" && <View style={{ flex: 1 }}><Btn kind="ghost" title={t("exclude")} onPress={() => { setExcluding(p.id); setReason(""); }} /></View>}
            </View>
          )}
        </Card>
      ))}
      {rows.length > limit && <Btn kind="ghost" title={`＋ ${rows.length - limit}`} onPress={() => setLimit(limit + 200)} />}
      <Confirm visible={ask} message={t("approve_all_confirm")} onNo={() => setAsk(false)} onYes={() => { setAsk(false); send("review", { status: "eligible", all_pending: true }); }} />
    </>
  );
}

export function DrawScreen({ id }: { id: number }) {
  const { t, c, toast } = useApp();
  const [x, reload] = useLoad<any>(`/api/contests/${id}`);
  const [res, setRes] = useState<any>(null);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [excludePrev, setExcludePrev] = useState(true);
  if (!x) return <Header title="…" />;
  const redraw = x.draws.length > 0;
  const run = async () => {
    setBusy(true);
    try {
      setRes(await api.call(`/api/contests/${id}/draw`, { expected_round: x.draws.length + 1, reason, exclude_previous: excludePrev }));
    } catch (e) { toast(e); reload(); }
    setBusy(false);
  };
  return (
    <>
      <Header title={t(redraw && !res ? "redraw" : "draw")} />
      <Wheel names={res?.wheel ?? []} winner={res?.winners[0] ?? null} onDone={() => setRevealed(true)} />
      {!res && redraw && (
        <>
          <Field label={t("redraw_reason")} value={reason} onChangeText={setReason} />
          <Toggle label={t("exclude_previous")} value={excludePrev} onChange={setExcludePrev} />
        </>
      )}
      {!res && <Btn kind="gold" title={t(redraw ? "redraw" : "draw")} busy={busy} onPress={run} testID="run-draw" />}
      {res && !revealed && <Txt center color={c.muted}>{t("drawing")}</Txt>}
      {res && revealed && (
        <Card style={{ borderColor: c.gold, borderWidth: 2, alignItems: "center", paddingVertical: 22 }}>
          <Txt center size={24} bold>{"🎉 " + t("congrats")}</Txt>
          {res.winners.map((w: string, i: number) => <Txt key={i} center size={26} bold color={c.gold}>{ltr("@" + w)}</Txt>)}
          <Txt center size={12} color={c.muted}>{fmtDate(res.drawn_at)}</Txt>
        </Card>
      )}
    </>
  );
}

export function WinnersScreen() {
  const { t, c } = useApp();
  const [data] = useLoad<any[]>("/api/winners");
  return (
    <>
      <Txt size={24} bold>{t("winners")}</Txt>
      {data?.length === 0 && <Txt center color={c.muted}>{t("no_winners")}</Txt>}
      {data?.map((d) => <DrawCard key={d.contest_id + "-" + d.round} d={d} title={d.prize_name} />)}
    </>
  );
}

export function SettingsScreen() {
  const { t, c, lang, setLang, dark, setDark, toast, reset } = useApp();
  const [ig, reloadIg] = useLoad<any>("/api/instagram");
  const [log, setLog] = useState<any[] | null>(null);
  const [pw, setPw] = useState({ current: "", next: "" });
  useEffect(() => {
    const s = AppState.addEventListener("change", (st) => { if (st === "active") reloadIg(); });
    return () => s.remove();
  }, [reloadIg]);
  const connect = async () => {
    try {
      const r = await api.call("/api/instagram/connect", {});
      await WebBrowser.openBrowserAsync(r.url);
      reloadIg();
    } catch (e) { toast(e); }
  };
  return (
    <>
      <Txt size={24} bold>{t("settings")}</Txt>
      <Card>
        <Txt bold color={c.gold}>{t("instagram")}</Txt>
        <Txt>{ig?.account ? "✓ " + ltr("@" + ig.account.username) : t("ig_none")}</Txt>
        <Txt size={12} color={c.muted}>{t("ig_perms")}</Txt>
        {ig?.account
          ? <Btn kind="danger" title={t("ig_disconnect")} onPress={async () => { try { await api.call("/api/instagram", undefined, "DELETE"); reloadIg(); } catch (e) { toast(e); } }} />
          : <Btn title={t("ig_connect")} onPress={connect} />}
        <Btn kind="ghost" title={t("ig_refresh")} onPress={reloadIg} />
      </Card>
      <Card>
        <Txt bold color={c.gold}>{t("language")}</Txt>
        {LANGS.map((l) => <Btn key={l.id} testID={"lang-" + l.id} kind={l.id === lang ? "purple" : "ghost"} title={l.name} onPress={() => setLang(l.id)} />)}
        <Toggle label={t("dark_mode")} value={dark} onChange={setDark} />
      </Card>
      <Card>
        <Txt bold color={c.gold}>{t("account")}</Txt>
        <Field placeholder={t("current_password")} ltr secureTextEntry value={pw.current} onChangeText={(v: string) => setPw({ ...pw, current: v })} />
        <Field placeholder={t("new_password")} ltr secureTextEntry value={pw.next} onChangeText={(v: string) => setPw({ ...pw, next: v })} />
        <Btn title={t("change_password")} onPress={async () => {
          try { const r = await api.call("/api/password", pw); await api.setToken(r.token); setPw({ current: "", next: "" }); toast({ code: "done" }); } catch (e) { toast(e); }
        }} />
      </Card>
      <Btn kind="ghost" title={t("audit")} onPress={async () => { try { setLog(log ? null : await api.call("/api/audit")); } catch (e) { toast(e); } }} />
      {log?.map((a, i) => (
        <Card key={i}><Txt size={12}>{`${fmtDate(a.at)}  —  ${a.action}${a.contest_id ? "  #" + a.contest_id : ""}  ${a.details}`}</Txt></Card>
      ))}
      <Btn kind="danger" title={t("logout")} onPress={async () => {
        try { await api.call("/api/logout", {}); } catch {}
        await api.setToken(""); reset({ name: "auth" });
      }} />
    </>
  );
}
