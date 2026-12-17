import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, StatusBar, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { api } from "./src/api";
import { Lang, LANGS } from "./src/i18n";
import { AppCtx, ctxFor, FadeIn, Route, themes, Txt } from "./src/ui";
import { AuthScreen, ContestScreen, DrawScreen, FormScreen, HomeScreen, ParticipantsScreen, SettingsScreen, WinnersScreen } from "./src/screens";

const TABS = [{ name: "home", icon: "⌂" }, { name: "winners", icon: "🏆" }, { name: "settings", icon: "⚙" }];

export default function App() {
  const [stack, setStack] = useState<Route[] | null>(null);
  const [lang, setLangState] = useState<Lang>("ar");
  const [dark, setDarkState] = useState(true);
  const [msg, setMsg] = useState("");
  const timer = useRef<any>(null);
  const { t, rtl } = useMemo(() => ctxFor(lang), [lang]);
  const tRef = useRef(t); tRef.current = t;

  const toast = useCallback((e: any) => {
    const code = e?.code ?? "server_error";
    setMsg(tRef.current(code) + (e?.detail ? `\n${e.detail}` : ""));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(""), 4500);
  }, []);
  const nav = useMemo(() => ({
    go: (r: Route) => setStack((s) => [...(s ?? []), r]),
    back: () => setStack((s) => (s && s.length > 1 ? s.slice(0, -1) : s)),
    reset: (r: Route) => setStack([r]),
  }), []);

  useEffect(() => {
    api.onUnauthorized(() => { api.setToken(""); setStack([{ name: "auth" }]); });
    (async () => {
      const l = (await SecureStore.getItemAsync("lang")) as Lang | null;
      if (l && LANGS.some((x) => x.id === l)) setLangState(l);
      setDarkState((await SecureStore.getItemAsync("theme")) !== "light");
      const s = await api.load();
      setStack([{ name: s.base && s.token ? "home" : "auth" }]);
    })();
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stack && stack.length > 1) { nav.back(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [stack, nav]);

  const c = dark ? themes.dark : themes.light;
  const ctx = useMemo(() => ({
    c, t, rtl, lang, dark, toast, ...nav,
    setLang: (l: Lang) => { setLangState(l); SecureStore.setItemAsync("lang", l); },
    setDark: (d: boolean) => { setDarkState(d); SecureStore.setItemAsync("theme", d ? "dark" : "light"); },
  }), [c, t, rtl, lang, dark, toast, nav]);

  if (!stack) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  const route = stack[stack.length - 1];
  const screen = {
    auth: <AuthScreen />, home: <HomeScreen />, winners: <WinnersScreen />, settings: <SettingsScreen />,
    form: <FormScreen id={route.id} />, contest: <ContestScreen id={route.id!} />,
    participants: <ParticipantsScreen id={route.id!} />, draw: <DrawScreen id={route.id!} replace={route.replace} />,
  }[route.name];
  const showTabs = TABS.some((x) => x.name === route.name);
  const top = Platform.OS === "android" ? (StatusBar.currentHeight ?? 24) : 0;

  return (
    <AppCtx.Provider value={ctx}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} backgroundColor={c.bg} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView key={route.name + (route.id ?? "")} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 18, paddingTop: top + 16, paddingBottom: 48, width: "100%", maxWidth: 640, alignSelf: "center" }}>
          <FadeIn>{screen}</FadeIn>
        </ScrollView>
        {showTabs && (
          <View style={{ flexDirection: "row", borderTopWidth: 1, borderColor: c.border, backgroundColor: c.card, paddingBottom: Platform.OS === "android" ? 28 : 12, paddingTop: 8 }}>
            {(rtl ? [...TABS].reverse() : TABS).map((x) => (
              <Pressable key={x.name} testID={"tab-" + x.name} onPress={() => nav.reset({ name: x.name })} style={{ flex: 1, alignItems: "center", gap: 2 }}>
                <Txt center size={21} color={x.name === route.name ? c.gold : c.muted}>{x.icon}</Txt>
                <Txt center size={11} color={x.name === route.name ? c.gold : c.muted}>{t(x.name)}</Txt>
              </Pressable>
            ))}
          </View>
        )}
        {msg ? (
          <Pressable onPress={() => setMsg("")} style={{ position: "absolute", left: 18, right: 18, bottom: 105, backgroundColor: "#2b1b3f", borderColor: "#f5c542", borderWidth: 1, borderRadius: 14, padding: 13 }}>
            <Txt center color="#f6f1ff" size={13}>{msg}</Txt>
          </Pressable>
        ) : null}
      </KeyboardAvoidingView>
    </AppCtx.Provider>
  );
}
