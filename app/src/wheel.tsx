import React, { useEffect, useRef } from "react";
import { Animated, Easing, View, useWindowDimensions } from "react-native";
import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";

const COLORS = ["#8b3dff", "#17111f", "#5b1fb3", "#2b1b3f"];
const MAX = 16;

// The winner is chosen by the server before the wheel moves; the wheel only reveals it.
export function Wheel({ names, winner, onDone }: { names: string[]; winner: string | null; onDone: () => void }) {
  const size = Math.min(useWindowDimensions().width - 56, 340);
  const spin = useRef(new Animated.Value(0)).current;
  const shown = React.useMemo(() => {
    let list = names.slice(0, MAX);
    if (winner && !list.includes(winner)) list = [...list.slice(0, MAX - 1), winner];
    while (list.length > 0 && list.length < 6) list = [...list, ...list];
    return list.length ? list : ["★", "★", "★", "★", "★", "★"];
  }, [names, winner]);
  const n = shown.length, step = 360 / n, r = size / 2;

  useEffect(() => {
    if (!winner) return;
    const i = shown.indexOf(winner);
    spin.setValue(0);
    Animated.timing(spin, { toValue: 360 * 6 + 360 - (i + 0.5) * step, duration: 5200, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished) onDone(); });
  }, [winner]);

  const pt = (deg: number, rad: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [r + rad * Math.cos(a), r + rad * Math.sin(a)];
  };
  return (
    <View style={{ width: size, height: size + 18, alignSelf: "center" }}>
      <Animated.View style={{ marginTop: 18, width: size, height: size,
        transform: [{ rotate: spin.interpolate({ inputRange: [0, 3600], outputRange: ["0deg", "3600deg"] }) }] }}>
        <Svg width={size} height={size}>
          {shown.map((name, i) => {
            const [x1, y1] = pt(i * step, r - 4), [x2, y2] = pt((i + 1) * step, r - 4);
            const mid = (i + 0.5) * step, [tx, ty] = pt(mid, r * 0.66);
            const label = name.length > 11 ? name.slice(0, 10) + "…" : name;
            return (
              <G key={i}>
                <Path d={`M${r},${r} L${x1},${y1} A${r - 4},${r - 4} 0 0 1 ${x2},${y2} Z`} fill={COLORS[(i + (n % 4 === 1 && i === n - 1 ? 1 : 0)) % 4]} stroke="#f5c542" strokeWidth={1} />
                <SvgText x={tx} y={ty} fill="#f6f1ff" fontSize={n > 10 ? 9 : 11} fontWeight="bold" textAnchor="middle" transform={`rotate(${mid - 90} ${tx} ${ty})`}>{label}</SvgText>
              </G>
            );
          })}
          <Circle cx={r} cy={r} r={r - 3} fill="none" stroke="#f5c542" strokeWidth={5} />
          <Circle cx={r} cy={r} r={r * 0.17} fill="#09070f" stroke="#f5c542" strokeWidth={4} />
        </Svg>
      </Animated.View>
      <View style={{ position: "absolute", top: 0, left: r - 15 }}>
        <Svg width={30} height={42}><Path d="M15 42 L1 8 Q15 -8 29 8 Z" fill="#f5c542" stroke="#09070f" strokeWidth={2} /></Svg>
      </View>
    </View>
  );
}
