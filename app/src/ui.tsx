import React, { createContext, useContext, useEffect, useRef } from "react";
import { ActivityIndicator, Animated, I18nManager, Pressable, Switch, Text, TextInput, View } from "react-native";
import { Lang, LANGS, translate } from "./i18n";

export const themes = {
  dark: { bg: "#09070f", card: "#17111f", border: "#322344", text: "#f6f1ff", muted: "#a797bd", purple: "#8b3dff", gold: "#f5c542", danger: "#ff5c6c" },
  light: { bg: "#f6f2fc", card: "#ffffff", border: "#e2d6f3", text: "#1c1027", muted: "#74638a", purple: "#7428e8", gold: "#a77900", danger: "#c92a3b" },
};
export type Theme = typeof themes.dark;
export type Route = { name: string; id?: number; replace?: string };
type Ctx = {
  c: Theme; t: (k: string) => string; rtl: boolean; lang: Lang; dark: boolean;
  setLang: (l: Lang) => void; setDark: (d: boolean) => void;
  go: (r: Route) => void; back: () => void; reset: (r: Route) => void; toast: (e: any) => void;
};
export const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);
export const ctxFor = (lang: Lang) => ({ t: translate(lang), rtl: LANGS.find((l) => l.id === lang)!.rtl });

// Direction is handled in-app, so switching language does not need a restart.
export const useDir = () => {
  const { rtl } = useApp();
  return {
    row: (rtl !== I18nManager.isRTL ? "row-reverse" : "row") as "row" | "row-reverse",
    text: { textAlign: (rtl ? "right" : "left") as "right" | "left", writingDirection: (rtl ? "rtl" : "ltr") as "rtl" | "ltr" },
  };
};

export function Txt({ children, size = 15, color, bold, center, style }: any) {
  const { c } = useApp();
  const d = useDir();
  return <Text style={[d.text, { color: color ?? c.text, fontSize: size, fontWeight: bold ? "700" : "400" }, center && { textAlign: "center" }, style]}>{children}</Text>;
}

export function Card({ children, onPress, style }: any) {
  const { c } = useApp();
  const s = [{ backgroundColor: c.card, borderColor: c.border, borderWidth: 1, borderRadius: 18, padding: 14, gap: 8 }, style];
  return onPress ? <Pressable onPress={onPress} style={s}>{children}</Pressable> : <View style={s}>{children}</View>;
}

export function Btn({ title, onPress, kind = "purple", busy, disabled, testID }: any) {
  const { c } = useApp();
  const bg = kind === "gold" ? "#f5c542" : kind === "danger" ? c.danger : kind === "ghost" ? "transparent" : c.purple;
  const fg = kind === "gold" ? "#1b1300" : kind === "ghost" ? c.text : "#fff";
  return (
    <Pressable testID={testID} disabled={busy || disabled} onPress={onPress}
      style={({ pressed }: any) => ({ backgroundColor: bg, borderRadius: 14, paddingVertical: 13, paddingHorizontal: 16, alignItems: "center",
        borderWidth: kind === "ghost" ? 1 : 0, borderColor: c.border, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 })}>
      {busy ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontWeight: "700", fontSize: 15, textAlign: "center" }}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, ltr, ...p }: any) {
  const { c } = useApp();
  const d = useDir();
  return (
    <View style={{ gap: 6 }}>
      {label ? <Txt size={13} color={c.muted}>{label}</Txt> : null}
      <TextInput placeholderTextColor={c.muted} autoCapitalize="none" {...p}
        style={[{ backgroundColor: c.card, color: c.text, borderColor: c.border, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
          ltr ? { textAlign: "left", writingDirection: "ltr" } : d.text, p.multiline && { minHeight: 90, textAlignVertical: "top" }]} />
    </View>
  );
}

export function Toggle({ label, value, onChange, badge }: any) {
  const { c } = useApp();
  const d = useDir();
  return (
    <View style={{ flexDirection: d.row, alignItems: "center", gap: 10 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt>{label}</Txt>
        {badge ? <Txt size={11} color={c.gold}>{badge}</Txt> : null}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: c.purple, false: c.border }} thumbColor={value ? "#f5c542" : "#999"} />
    </View>
  );
}

export function FadeIn({ children }: any) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.timing(v, { toValue: 1, duration: 280, useNativeDriver: true }).start(); }, [v]);
  return <Animated.View style={{ gap: 14, opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }}>{children}</Animated.View>;
}

export function Header({ title }: { title: string }) {
  const { back, t, c } = useApp();
  const d = useDir();
  return (
    <View style={{ flexDirection: d.row, alignItems: "center", justifyContent: "space-between" }}>
      <Txt size={22} bold style={{ flex: 1 }}>{title}</Txt>
      <Pressable onPress={back} hitSlop={12} style={{ padding: 8 }}><Txt color={c.gold}>{t("close")}</Txt></Pressable>
    </View>
  );
}

// Keep handles and dates left-to-right inside RTL text.
export const ltr = (s: string) => "\u2066" + s + "\u2069";
export function fmtDate(iso: string, tz?: string) {
  const d = new Date(iso);
  try {
    return ltr(new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(d));
  } catch { return ltr(d.toLocaleString()); }
}
