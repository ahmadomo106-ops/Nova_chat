import React, { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Btn, Card, Txt, useApp, useDir } from "./ui";

export type DT = { date: string; time: string };
const p2 = (n: number) => String(n).padStart(2, "0");
const ZONES = ["Asia/Damascus", "Asia/Baghdad", "Asia/Beirut", "Asia/Amman", "Asia/Riyadh", "Asia/Dubai", "Asia/Qatar", "Asia/Kuwait",
  "Africa/Cairo", "Europe/Istanbul", "Asia/Tehran", "Europe/Berlin", "Europe/Stockholm", "Europe/Amsterdam", "Europe/London",
  "America/New_York", "America/Los_Angeles", "UTC"];

function Sheet({ visible, children }: any) {
  return (
    <Modal visible={visible} transparent animationType="fade">
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,.7)", justifyContent: "center", padding: 20 }}>
        <Card style={{ maxHeight: "85%", gap: 14 }}>{children}</Card>
      </View>
    </Modal>
  );
}

export function DateTimeField({ label, value, onChange }: { label: string; value: DT; onChange: (v: DT) => void }) {
  const { c, t } = useApp();
  const d = useDir();
  const [open, setOpen] = useState(false);
  const [y, m, day] = value.date.split("-").map(Number);
  const [hh, mm] = value.time.split(":").map(Number);
  const [view, setView] = useState({ y, m });
  const days = new Date(view.y, view.m, 0).getDate();
  const offset = new Date(view.y, view.m - 1, 1).getDay();
  const move = (k: number) => { const x = new Date(view.y, view.m - 1 + k, 1); setView({ y: x.getFullYear(), m: x.getMonth() + 1 }); };
  const setTime = (h: number, min: number) => onChange({ ...value, time: `${p2((h + 24) % 24)}:${p2((min + 60) % 60)}` });
  const Step = ({ txt, fn, id }: any) => (
    <Pressable testID={id} onPress={fn} style={{ width: 42, height: 42, borderRadius: 12, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center" }}>
      <Txt size={20} color={c.gold} center>{txt}</Txt>
    </Pressable>
  );
  return (
    <View style={{ gap: 6 }}>
      <Txt size={13} color={c.muted}>{label}</Txt>
      <Card onPress={() => setOpen(true)}><Txt center bold style={{ writingDirection: "ltr" }}>{`${value.date}   ${value.time}`}</Txt></Card>
      <Sheet visible={open}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Step txt="‹" fn={() => move(-1)} />
          <Txt bold center>{`${view.y} / ${p2(view.m)}`}</Txt>
          <Step txt="›" fn={() => move(1)} id="next-month" />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
          {Array.from({ length: offset }, (_, i) => <View key={"e" + i} style={{ width: "14.28%" }} />)}
          {Array.from({ length: days }, (_, i) => {
            const sel = view.y === y && view.m === m && i + 1 === day;
            return (
              <Pressable key={i} onPress={() => onChange({ ...value, date: `${view.y}-${p2(view.m)}-${p2(i + 1)}` })}
                style={{ width: "14.28%", height: 38, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: sel ? c.purple : "transparent" }}>
                <Txt center color={sel ? "#fff" : c.text}>{i + 1}</Txt>
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-around" }}>
          {[{ k: "hours", v: hh, up: () => setTime(hh + 1, mm), dn: () => setTime(hh - 1, mm) },
            { k: "minutes", v: mm, up: () => setTime(hh, mm + 5), dn: () => setTime(hh, mm - 5) }].map((u) => (
            <View key={u.k} style={{ alignItems: "center", gap: 6 }}>
              <Txt size={12} color={c.muted} center>{t(u.k)}</Txt>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Step txt="−" fn={u.dn} />
                <Txt size={24} bold center style={{ minWidth: 34 }}>{p2(u.v)}</Txt>
                <Step txt="+" fn={u.up} />
              </View>
            </View>
          ))}
        </View>
        <Btn title={t("done")} onPress={() => setOpen(false)} testID="picker-done" />
      </Sheet>
    </View>
  );
}

export function ZoneField({ value, onChange }: { value: string; onChange: (z: string) => void }) {
  const { c, t } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Txt size={13} color={c.muted}>{t("timezone")}</Txt>
      <Card onPress={() => setOpen(true)}><Txt center>{value}</Txt></Card>
      <Sheet visible={open}>
        <ScrollView>
          {ZONES.map((z) => (
            <Pressable key={z} onPress={() => { onChange(z); setOpen(false); }} style={{ padding: 13, borderRadius: 12, backgroundColor: z === value ? c.purple : "transparent" }}>
              <Txt center color={z === value ? "#fff" : c.text}>{z}</Txt>
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    </View>
  );
}

export function Confirm({ visible, message, onYes, onNo }: any) {
  const { t } = useApp();
  return (
    <Sheet visible={visible}>
      <Txt center>{message}</Txt>
      <Btn title={t("confirm")} kind="gold" onPress={onYes} testID="confirm-yes" />
      <Btn title={t("close")} kind="ghost" onPress={onNo} />
    </Sheet>
  );
}
