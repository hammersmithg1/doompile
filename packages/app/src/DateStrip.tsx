import { memo, useLayoutEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { addDays, dateFromKey, localDateKey } from "./daily";
import type { AppColors } from "./theme";
import { useHorizontalDrag } from "./horizontal";
import { haptic, webA11y } from "./Ui";

const labels = ["ВС", "ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ"];
const format = new Intl.DateTimeFormat("ru", { weekday: "long", day: "numeric", month: "long" });
const clamp = (amount: number) => Math.min(7, Math.max(-7, amount));

/** Keep the selected date centered. Seven spare cells on either side let a
 * single drag cross a week, month or year without moving the Daily feed. */
export const DateStrip = memo(function DateStrip({
  date, colors, markers, enabled, height, reduce, onSelect,
}: {
  date: string;
  colors: AppColors;
  markers: string;
  enabled: boolean;
  height: number;
  reduce: boolean;
  onSelect: (date: string) => void;
}) {
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  const offset = useRef(0);
  const settling = useRef(false);
  const suppress = useRef(0);
  const today = localDateKey();
  const step = width / 7;
  useLayoutEffect(() => {
    x.setValue(0);
    settling.current = false;
    offset.current = 0;
    return () => x.stopAnimation();
  }, [x, date, width, enabled]);
  const settle = (steps: number) => {
    if (settling.current || !enabled) return;
    settling.current = true;
    const complete = () => {
      if (steps) {
        haptic();
        onSelect(addDays(date, steps));
      } else {
        x.setValue(0);
        settling.current = false;
      }
    };
    if (reduce) complete();
    else Animated.timing(x, {
      toValue: -steps * step,
      duration: 165,
      useNativeDriver: Platform.OS !== "web",
    }).start(({ finished }) => { if (finished) complete(); });
  };
  const handlers = useHorizontalDrag({
    canStart: () => enabled && step > 0 && !settling.current,
    move: (dx) => {
      offset.current = clamp(dx / step);
      if (!reduce) x.setValue(offset.current * step);
    },
    finish: (commit, velocity) => {
      suppress.current = Date.now() + 180;
      const distance = offset.current;
      offset.current = 0;
      // Momentum biases the nearest day by at most one step. A short
      // accidental movement or reversing back to the origin never navigates.
      const speed = distance * velocity > 0 && Math.abs(distance) > .36 ? Math.min(1, Math.abs(velocity) * .5) : 0;
      const target = Math.sign(distance) * Math.round(Math.abs(distance) + speed);
      settle(commit ? -clamp(target) : 0);
    },
  });
  return (
    <View {...handlers} onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={[{ height, overflow: "hidden" }, Platform.OS === "web" && { touchAction: "pan-y" } as never]}>
      <Animated.View style={{ width: "300%", flexDirection: "row", height, marginLeft: "-100%",
        transform: [{ translateX: x }] }}>
        {Array.from({ length: 21 }, (_, i) => {
          const index = i - 10;
          const day = addDays(date, index);
          const value = dateFromKey(day);
          const selected = index === 0;
          const hidden = !enabled || Math.abs(index) > 3;
          const current = day === today;
          return (
            <Pressable key={day} accessibilityRole="button"
              accessibilityLabel={format.format(value) + (current ? ", сегодня" : "")}
              accessible={!hidden} accessibilityElementsHidden={hidden}
              importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
              disabled={hidden} accessibilityState={{ selected, disabled: hidden }}
              {...webA11y({ hidden, pressed: selected, disabled: hidden })}
              testID={hidden ? undefined : "date-" + day}
              onPress={() => {
                if (Date.now() < suppress.current || settling.current) return;
                if (selected) onSelect(day);
                else settle(index);
              }}
              style={s.cell}>
              <Text maxFontSizeMultiplier={1.2} style={[s.label, { color: colors.muted }]}>{labels[value.getDay()]}</Text>
              <View style={[s.number, { backgroundColor: selected ? colors.lime : "transparent",
                borderColor: current && !selected ? colors.accent : "transparent" }]}>
                <Text maxFontSizeMultiplier={1.2} style={{ fontSize: 16, fontWeight: selected || current ? "700" : "400",
                  color: selected ? colors.onLime : colors.text }}>{value.getDate()}</Text>
              </View>
              <View style={[s.marker, { backgroundColor: markers[i] === "2" ? colors.accent :
                markers[i] === "1" ? colors.muted : "transparent" }]} />
            </Pressable>
          );
        })}
      </Animated.View>
    </View>
  );
});
const s = StyleSheet.create({
  cell: { flex: 1, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 10, lineHeight: 14 },
  number: { minWidth: 32, minHeight: 28, paddingHorizontal: 2, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderRadius: 10 },
  marker: { width: 3, height: 3, borderRadius: 2, marginTop: 1 },
});
