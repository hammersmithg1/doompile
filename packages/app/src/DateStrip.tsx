import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { addDays, dateFromKey, localDateKey } from "./daily";
import type { AppColors } from "./theme";
import { useHorizontalDrag } from "./horizontal";
import { haptic, webA11y } from "./Ui";

const labels = ["ВС", "ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ"];
const format = new Intl.DateTimeFormat("ru", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const clamp = (amount: number) => Math.min(7, Math.max(-7, amount));

/** Only activation changes the selected date. A drag moves the visible
 * window, including across month and year boundaries. */
export const DateStrip = memo(function DateStrip({
  date, center, colors, markers, enabled, height, reduce, reset, onBrowse, onSelect,
}: {
  date: string;
  center: string;
  onBrowse: (day: string) => void;
  colors: AppColors;
  markers: string;
  enabled: boolean;
  height: number;
  reduce: boolean;
  reset: number;
  onSelect: (date: string) => void;
}) {
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  const offset = useRef(0);
  const settling = useRef(false);
  const activation = useRef<{ day: string; from: number } | null>(null);
  const focused = useRef<string | null>(null);
  const cells = useRef(new Map<string, View>());
  const today = localDateKey();
  const step = width / 7;
  useLayoutEffect(() => {
    const move = activation.current;
    activation.current = null;
    // The new day and composer are already bound. Animate the cells from
    // their previous offset. Cancelling this motion must not cancel the tap.
    const from = enabled && move?.day === center && center === date ? move.from : 0;
    x.setValue(from);
    if (from) Animated.timing(x, {
      toValue: 0, duration: 165, useNativeDriver: Platform.OS !== "web",
    }).start();
    settling.current = false;
    offset.current = 0;
    if (enabled && focused.current) cells.current.get(focused.current)?.focus();
    focused.current = null;
    return () => x.stopAnimation();
  }, [x, date, center, width, enabled, reset]);
  const choose = (day: string, index: number) => {
    if (!enabled) return;
    x.stopAnimation();
    settling.current = false;
    if (!index) x.setValue(0);
    activation.current = !reduce && index ? { day, from: index * step } : null;
    haptic();
    onSelect(day);
  };
  const settle = (steps: number) => {
    if (settling.current || !enabled) return;
    settling.current = true;
    const complete = () => {
      settling.current = false;
      if (steps) onBrowse(addDays(center, steps));
      else x.setValue(0);
    };
    if (reduce) complete();
    else Animated.timing(x, {
      toValue: -steps * step,
      duration: 165,
      useNativeDriver: Platform.OS !== "web",
    }).start(({ finished }) => { if (finished) complete(); });
  };
  const handlers = useHorizontalDrag({
    enabled,
    canStart: () => step > 0 && !settling.current,
    move: (dx) => {
      offset.current = clamp(dx / step);
      if (!reduce) x.setValue(offset.current * step);
    },
    finish: (commit, velocity) => {
      const distance = offset.current;
      offset.current = 0;
      // Momentum biases the nearest day by at most one step. A short
      // accidental movement or reversing back to the origin stays in place.
      const speed = distance * velocity > 0 && Math.abs(distance) > .36 ? Math.min(1, Math.abs(velocity) * .5) : 0;
      const target = Math.sign(distance) * Math.round(Math.abs(distance) + speed);
      settle(commit ? -clamp(target) : 0);
    },
  });
  const browseByKey = (event: KeyboardEvent, day: string) => {
    if (!enabled || settling.current || event.altKey || event.metaKey || event.ctrlKey) return;
    const steps = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 :
      event.key === "PageUp" ? -7 : event.key === "PageDown" ? 7 : 0;
    if (!steps) return;
    event.preventDefault();
    const next = addDays(day, steps);
    focused.current = next;
    onBrowse(addDays(center, steps));
  };
  return (
    <View {...handlers} onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={[{ height, overflow: "hidden" }, Platform.OS === "web" && { touchAction: "pan-y" } as never]}>
      <Animated.View style={{ width: "300%", flexDirection: "row", height, marginLeft: "-100%",
        transform: [{ translateX: x }] }}>
        {Array.from({ length: 21 }, (_, i) => {
          const index = i - 10;
          const day = addDays(center, index);
          const value = dateFromKey(day);
          const selected = day === date;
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
              {...(Platform.OS === "web" && !hidden ? {
                ref: (node: View | null) => {
                  if (node) cells.current.set(day, node);
                  else cells.current.delete(day);
                },
                onKeyDown: (event: KeyboardEvent) => browseByKey(event, day),
              } : {})}
              onPress={() => choose(day, index)}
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
