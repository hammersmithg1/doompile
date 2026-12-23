import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Animated,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputProps,
} from "react-native";
import { addDays, dateFromKey, localDateKey } from "./daily";
import { dismissArea, Icon, IconButton, useDesktop, useHover, webA11y } from "./Ui";
import type { AppColors } from "./theme";
import { dayLabel } from "./library";
import { SwipeScrollView, useDismissSwipe, type RowMenu } from "./SwipeActions";
import { DragWindowInset, type DropBox } from "./DragSurface";
import { useReducedMotion } from "./useReducedMotion";

const MenuLayout = createContext(false);
const ButtonRow = createContext(false);
type PanelElement = ReactElement<{ menu?: RowMenu; close: () => void }>;
type PanelOutlet = (id: string, sheet: PanelElement | null) => void;
const SheetOutlet = createContext<PanelOutlet | null>(null);
const SheetFocus = createContext<((field: TextInput, active: boolean) => void) | null>(null);

/** Render a sheet above both navigation and content. Keeping its source
 * mounted preserves a draft, selection and the scroll position underneath. */
export function SheetHost({ children, dismiss }: {
  children: ReactNode;
  dismiss?: { current: (() => void) | undefined };
}) {
  const [panels, setPanels] = useState(new Map<string, PanelElement>());
  const show = useCallback<PanelOutlet>((id, element) => {
    setPanels((old) => {
      if (!element && !old.has(id)) return old;
      const next = new Map(old);
      if (element) next.set(id, element);
      else next.delete(id);
      return next;
    });
  }, []);
  const panel = Array.from(panels.values()).at(-1);
  // The preview must not cancel the underlying iOS responder or make the
  // original DOM target inert before the user decides to release or drag.
  const blocked = !!panel && !panel.props.menu?.held;
  useLayoutEffect(() => {
    if (dismiss) dismiss.current = panel?.props.close;
    return () => { if (dismiss) dismiss.current = undefined; };
  }, [dismiss, panel]);
  return (
    <SheetOutlet.Provider value={show}>
      <View
        style={{ flex: 1, minHeight: 0 }}
        pointerEvents={blocked ? "none" : "auto"}
        importantForAccessibility={blocked ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={blocked}
        {...webA11y({ hidden: blocked })}
        {...(Platform.OS === "web" ? { inert: blocked } : {})}
      >
        {children}
      </View>
      {panel}
    </SheetOutlet.Provider>
  );
}

export function Sheet(props: Parameters<typeof Panel>[0]) {
  const show = useContext(SheetOutlet);
  const id = useId();
  useLayoutEffect(() => {
    return () => show?.(id, null);
  }, [id, show]);
  useLayoutEffect(() => {
    // Different meetings can share a panel title. Each sheet owns its inputs.
    show?.(id, <Panel key={id + props.title} {...props} />);
  });
  return show ? null : <Panel {...props} />;
}

function Panel({
  title,
  children,
  colors,
  close,
  footer,
  menu,
  anchor,
  desktopWidth,
}: {
  title: string;
  children: ReactNode;
  colors: AppColors;
  close: () => void;
  footer?: ReactNode;
  menu?: RowMenu;
  anchor?: RefObject<View | null>;
  desktopWidth?: number;
}) {
  const { width } = useWindowDimensions();
  const desktop = useDesktop();
  const wide = desktop || width >= 650;
  const popover = desktop && !!(menu || anchor);
  const held = !!menu?.held;
  useDismissSwipe(undefined, !held);
  const inset = useContext(DragWindowInset);
  const plane = useRef<View>(null);
  const [frame, setFrame] = useState<DropBox>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [button, setButton] = useState<DropBox>();
  const trigger = desktop && anchor;
  // Keyboard activation has no pointer coordinates. Open from the edge
  // of the control and measure it again if the containing window resizes.
  const point = menu?.point ?? (trigger && button ?
    { x: button.x + button.width, y: button.y + button.height } : undefined);
  const anchored = point && frame && size;
  let position;
  if (point && frame && size) {
    const y = point.y - frame.y - (trigger ? 0 : inset);
    const above = y - (trigger && button ? button.height : 0);
    const below = frame.height - y;
    const gap = desktop ? 4 : 26;
    const top = below >= size.height + gap + 12 || below >= above ? y + gap : above - size.height - gap;
    position = {
      position: "absolute" as const,
      ...(trigger && { maxHeight: Math.max(140, Math.max(above, below) - gap - 12) }),
      top: Math.max(10, Math.min(top, frame.height - size.height - 10)),
      left: Math.max(10, Math.min(point.x - frame.x - (trigger ? size.width : desktop ? 4 : size.width / 2), frame.width - size.width - 10)),
    };
  }
  const reduce = useReducedMotion();
  const [appear] = useState(() => new Animated.Value(menu && !reduce ? 0 : 1));
  const ready = (!point && !trigger) || !!anchored;
  useLayoutEffect(() => {
    if (!ready || !menu) return;
    if (reduce) return appear.setValue(1);
    const animation = Animated.timing(appear, {
      toValue: 1, duration: 125, useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => animation.stop();
  }, [appear, ready, reduce, !!menu]);
  const dialog = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const field = useRef<TextInput | null>(null);
  const pass = useRef(0);
  // KeyboardAvoidingView resizes this sheet, but the fixed submit row can
  // still cover the focused field. Compare the actual scroll viewport.
  const reveal = useCallback(() => {
    const input = field.current;
    const token = ++pass.current;
    if (!input && Platform.OS !== "web") return;
    requestAnimationFrame(() => {
      const viewport = scroll.current?.getNativeScrollRef();
      if (!viewport || token !== pass.current) return;
      if (Platform.OS === "web") {
        // React DOM can focus an autoFocus element before its ref is set.
        const active = document.activeElement;
        if (
          (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
          (viewport as unknown as HTMLElement).contains(active)
        )
          active.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      if (!input) return;
      viewport.measureInWindow((_left: number, top: number, _width: number, height: number) => {
        if (token !== pass.current || height <= 0) return;
        input.measureInWindow((_x, y, _w, h) => {
          if (token !== pass.current || field.current !== input || h <= 0) return;
          const margin = Math.min(10, height / 10);
          const bottom = top + height - margin;
          const delta =
            y < top + margin || h > height - 2 * margin ? y - top - margin : Math.max(0, y + h - bottom);
          if (Math.abs(delta) > 0.5)
            scroll.current?.scrollTo({ y: Math.max(0, offset.current + delta), animated: false });
        });
      });
    });
  }, []);
  const focus = useCallback(
    (input: TextInput, active: boolean) => {
      if (!active && field.current !== input) return;
      field.current = active ? input : null;
      reveal();
    },
    [reveal],
  );
  useEffect(() => {
    const keyboard = Platform.OS === "ios" ? Keyboard.addListener("keyboardDidShow", reveal) : null;
    return () => {
      pass.current++;
      field.current = null;
      keyboard?.remove();
    };
  }, [reveal]);
  const dismiss = useRef(close);
  dismiss.current = close;
  useEffect(() => {
    if (held || Platform.OS !== "web") return;
    const element = dialog.current as unknown as HTMLElement;
    const previous = document.activeElement;
    const targets = () =>
      Array.from(element.querySelectorAll<HTMLElement>('button,input,textarea,[tabindex="0"]')).filter(
        (el) => el.offsetWidth && !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true",
      );
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss.current();
      }
      if (popover && (event.key === "ArrowDown" || event.key === "ArrowUp") &&
          !element.querySelector("input,textarea")) {
        const commands = targets().filter(el => el.hasAttribute("data-menu-command"));
        if (!commands.length) return;
        event.preventDefault();
        const at = commands.indexOf(document.activeElement as HTMLElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        commands.at(at < 0 ? (step > 0 ? 0 : -1) : (at + step) % commands.length)?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const list = targets();
      if (!list.length) return;
      const focused = document.activeElement;
      if (!element.contains(focused) || focused === (event.shiftKey ? list[0] : list.at(-1))) {
        event.preventDefault();
        (event.shiftKey ? list.at(-1) : list[0])?.focus();
      }
    };
    const frame = requestAnimationFrame(() => {
      if (!element.contains(document.activeElement)) {
        const first = popover ? targets().find(el => el.hasAttribute("data-menu-command")) : null;
        (first ?? targets()[0])?.focus({ preventScroll: true });
      }
    });
    document.addEventListener("keydown", keys);
    element.addEventListener("focusin", reveal);
    window.addEventListener("resize", reveal);
    return () => {
      element.removeEventListener("focusin", reveal);
      window.removeEventListener("resize", reveal);
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", keys);
      if (previous instanceof HTMLElement && previous.isConnected && !element.contains(previous))
        previous.focus({ preventScroll: true });
    };
  }, [reveal, held, popover]);
  return (
    <Animated.View
      ref={plane}
      pointerEvents={held ? "none" : "auto"}
      onLayout={point || trigger ? () => {
        plane.current?.measure((_x, _y, width, height, x, y) => setFrame({ x, y, width, height }));
        if (trigger) {
          if (!trigger.current) return close();
          trigger.current.measure((_x, _y, width, height, x, y) => setButton({ x, y, width, height }));
        }
      } : undefined}
      style={[
        StyleSheet.absoluteFill,
        { zIndex: 50, alignItems: "center", justifyContent: menu || wide ? "center" : "flex-end" },
        (menu || popover) && { opacity: ready ? appear : 0 },
      ]}
      accessibilityViewIsModal={!held}
      accessibilityElementsHidden={held}
      {...webA11y({ hidden: held })}
      onAccessibilityEscape={close}
    >
      <Pressable
        accessibilityRole="button"
        {...dismissArea} accessibilityLabel="Закрыть окно"
        onPress={close}
        style={[StyleSheet.absoluteFill, { backgroundColor: popover ? "transparent" : menu ? "#0e101638" : "#15161b55" }]}
      />
      <View
        ref={dialog}
        testID={menu ? "row-menu" : undefined}
        onLayout={point || trigger ? e => {
          const { width, height } = e.nativeEvent.layout;
          setSize(old => old?.width === width && old.height === height ? old : { width, height });
        } : undefined}
        {...(Platform.OS === "web"
          ? { "aria-modal": !held, role: "dialog" as const, "aria-label": title, inert: held }
          : {})}
        style={[
          styles.sheet,
          { backgroundColor: colors.surface, borderColor: colors.line },
          wide && { borderRadius: 22, maxHeight: "92%" },
          menu && styles.menu,
          desktop && { borderRadius: 14, borderTopLeftRadius: 14, borderTopRightRadius: 14, borderWidth: 1 },
          // With overflow:hidden, Fabric's boxShadow inserts an unflipped
          // NSView. It reverses the header and footer but not their hit areas.
          desktop && Platform.OS === "web" && { boxShadow: "0px 5px 24px rgba(0,0,0,0.16)" },
          desktop && !!desktopWidth && { width: "94%", maxWidth: desktopWidth },
          popover && { maxWidth: menu ? 278 : 358, paddingBottom: 2 },
          position,
        ]}
      >
        <View style={[styles.sheetTitle, menu && {
          paddingVertical: 2, paddingLeft: 17, paddingRight: 4,
          borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth,
        }]}>
          <Text numberOfLines={menu ? 2 : undefined} style={[{ flex: 1, color: colors.text, fontSize: desktop ? 18 : 21, fontWeight: "700" },
            menu && { color: colors.muted, fontSize: 14, fontWeight: "600", paddingVertical: 8 }]}>{title}</Text>
          <IconButton colors={colors} name="x" compact={desktop} label="Закрыть" onPress={close} />
        </View>
        <SwipeScrollView
          ref={scroll}
          onLayout={reveal}
          scrollEventThrottle={16}
          onScroll={(event) => {
            offset.current = event.nativeEvent.contentOffset.y;
          }}
          keyboardShouldPersistTaps="handled"
          // React Native Web also blurs on programmatic scroll-to-reveal.
          keyboardDismissMode={Platform.OS === "web" ? "none" : "on-drag"}
          style={{ flexShrink: 1, flexGrow: 0 }}
          contentContainerStyle={menu ? { paddingHorizontal: desktop ? 5 : 10, paddingVertical: 4 } :
            { paddingHorizontal: 20, paddingBottom: 20, gap: desktop ? 8 : 12 }}
        >
          <SheetFocus.Provider value={focus}>
            <MenuLayout.Provider value={popover}>{children}</MenuLayout.Provider>
          </SheetFocus.Provider>
        </SwipeScrollView>
        {footer && (
          <View
            style={{
              paddingHorizontal: 20,
              paddingBottom: 17,
              paddingTop: 12,
              borderTopColor: colors.line,
              borderTopWidth: StyleSheet.hairlineWidth,
            }}
          >
            {footer}
          </View>
        )}
      </View>
    </Animated.View>
  );
}

export function Choice({
  label,
  colors,
  selected,
  onPress,
  testID,
  icon,
  count,
  disabled,
}: {
  label: string;
  colors: AppColors;
  selected?: boolean;
  onPress: () => void;
  testID?: string;
  icon?: Parameters<typeof Icon>[0]["name"];
  count?: number;
  disabled?: boolean;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      {...(desktop && hover)}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ selected, disabled }}
      {...webA11y({ pressed: selected })}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        desktop && { minHeight: 32, borderRadius: 8, paddingHorizontal: 11, borderWidth: 1,
          borderColor: hovered ? colors.muted : "transparent" },
        {
          backgroundColor: selected ? colors.limeSoft : colors.tool,
          opacity: disabled ? 0.55 : pressed ? 0.6 : 1,
        },
      ]}
    >
      {icon && <Icon name={icon} color={colors.text} size={16} />}
      <Text
        numberOfLines={1}
        style={{ color: colors.text, fontWeight: selected ? "600" : "400", fontSize: 14, flexShrink: 1 }}
      >
        {label}
      </Text>
      {count !== undefined && <Text style={{ color: colors.muted, fontSize: 12 }}>{count}</Text>}
    </Pressable>
  );
}

/** Phone confirmations stack with the main action first. On a desktop
 * the safe action precedes the explicit commit at the bottom right. */
export function DialogActions({ colors, cancel, cancelID, mobileCancel = true, children }: {
  colors: AppColors; cancel: () => void; cancelID?: string; mobileCancel?: boolean; children: ReactNode;
}) {
  const desktop = useDesktop();
  const back = <Action colors={colors} label="Отмена" testID={cancelID} onPress={cancel} />;
  if (!desktop) return <>{children}{mobileCancel && back}</>;
  return (
    <ButtonRow.Provider value>
      <View style={[controls.row, { justifyContent: "flex-end", flexWrap: "wrap", marginTop: 4 }]}>
        {back}
        {children}
      </View>
    </ButtonRow.Provider>
  );
}

export function Action({
  label,
  colors,
  disabled,
  onPress,
  testID,
  icon,
  primary,
  danger,
  detail,
}: {
  label: string;
  colors: AppColors;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
  icon?: Parameters<typeof Icon>[0]["name"];
  primary?: boolean;
  danger?: boolean;
  detail?: string;
}) {
  const color = danger ? colors.danger : primary ? colors.onLime : colors.text;
  const compact = useContext(MenuLayout);
  const button = useContext(ButtonRow);
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      {...(desktop ? hover : {})}
      {...(compact && Platform.OS === "web" ? { dataSet: { menuCommand: "" } } : {})}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        desktop && { minHeight: 38, borderRadius: 8 },
        compact && { minHeight: 32, paddingVertical: 5, gap: 9, paddingHorizontal: 9 },
        {
          backgroundColor: primary ? colors.lime : pressed || hovered && !disabled ? colors.tool : "transparent",
          opacity: disabled ? 0.48 : pressed ? 0.75 : 1,
          justifyContent: primary ? "center" : "flex-start",
        },
        button && { justifyContent: "center", minHeight: 34, minWidth: 96, gap: 7, paddingHorizontal: 15,
          backgroundColor: danger ? colors.urgent : primary ? colors.lime : colors.tool,
          borderWidth: 1, borderColor: hovered && !disabled ? colors.muted : "transparent" },
      ]}
    >
      {icon && <Icon name={icon} color={color} size={compact || button ? 16 : 21} />}
      <View style={{ flexShrink: 1, gap: 3 }}>
        <Text style={{ fontSize: compact || button ? 14 : desktop ? 15 : 16, fontWeight: primary ? "700" : "500", color }}>{label}</Text>
        {detail && <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>{detail}</Text>}
      </View>
    </Pressable>
  );
}
// A sheet's text passes through the outlet one render after the input event.
// Writing that stale value back to UIKit can drop several characters at once.
// Only seed free text on mount. Explicit resets use clear() or a new key.
export const DraftInput = forwardRef<TextInput, TextInputProps>(function DraftInput(
  { value, ...props },
  ref,
) {
  const initialValue = useRef(value ?? props.defaultValue);
  return (
    <TextInput
      {...props}
      ref={ref}
      value={Platform.OS === "web" ? value : undefined}
      defaultValue={Platform.OS === "web" ? props.defaultValue : initialValue.current}
    />
  );
});

export function Field({
  colors,
  style,
  draft,
  ...props
}: TextInputProps & { colors: AppColors; draft?: boolean }) {
  const desktop = useDesktop();
  const Input = draft ? DraftInput : TextInput;
  const track = useContext(SheetFocus);
  const input = useRef<TextInput>(null);
  useEffect(() => {
    const node = input.current;
    if (!track || !node) return;
    if (node.isFocused()) track(node, true);
    return () => track(node, false);
  }, [track]);
  return (
    <Input
      ref={input}
      placeholderTextColor={colors.muted}
      {...props}
      onFocus={(event) => {
        if (input.current) track?.(input.current, true);
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        if (input.current) track?.(input.current, false);
        props.onBlur?.(event);
      }}
      style={[styles.field, { color: colors.text, backgroundColor: colors.tool },
        desktop && { minHeight: 34, fontSize: 15, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8 }, style]}
    />
  );
}

export function DateChoice({
  value,
  onChange,
  colors,
  allowClear = false,
  prefix = "choose",
}: {
  prefix?: string;
  value: string | null;
  onChange: (day: string | null) => void;
  colors: AppColors;
  allowClear?: boolean;
}) {
  const today = localDateKey();
  const [month, setMonth] = useState((value || today).slice(0, 7) + "-01");
  const [expanded, setExpanded] = useState(false);
  const first = addDays(month, 1 - (dateFromKey(month).getDay() || 7));
  function step(direction: number) {
    const d = dateFromKey(month);
    d.setMonth(d.getMonth() + direction);
    setMonth(localDateKey(d));
  }
  function change(date: string | null) {
    setExpanded(false);
    if (date) setMonth(date.slice(0, 7) + "-01");
    onChange(date);
  }
  const tomorrow = addDays(today, 1);
  const custom = Boolean(value && ![today, tomorrow].includes(value));
  return (
    <View style={{ gap: 8 }}>
      <View style={controls.wrap}>
        <Choice
          label="Сегодня"
          testID={prefix + "-today"}
          colors={colors}
          selected={value === today}
          onPress={() => change(today)}
        />
        <Choice
          label="Завтра"
          testID={prefix + "-tomorrow"}
          colors={colors}
          selected={value === tomorrow}
          onPress={() => change(tomorrow)}
        />
        <Choice
          label={custom ? dayLabel(value!) : "Дата"}
          testID={prefix + "-date"}
          icon="calendar"
          colors={colors}
          selected={custom || expanded}
          onPress={() => {
            Keyboard.dismiss();
            setExpanded((v) => !v);
          }}
        />
        {allowClear && (
          <Choice label="Без даты" colors={colors} selected={!value} onPress={() => change(null)} />
        )}
      </View>
      {expanded && (
        <View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <IconButton
              name="chevron-right"
              style={{ transform: [{ rotate: "180deg" }] }}
              label="Месяц назад"
              colors={colors}
              onPress={() => step(-1)}
            />
            <Text style={{ fontSize: 16, color: colors.text, fontWeight: "600" }}>
              {dateFromKey(month).toLocaleDateString("ru", { month: "long", year: "numeric" })}
            </Text>
            <IconButton name="chevron-right" label="Месяц вперёд" colors={colors} onPress={() => step(1)} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((d) => (
              <Text
                key={d}
                style={{ textAlign: "center", width: "14.28%", color: colors.muted, fontSize: 12 }}
              >
                {d}
              </Text>
            ))}
            {Array.from({ length: 42 }, (_, i) => addDays(first, i)).map((d) => (
              <Pressable
                key={d}
                accessibilityRole="button"
                accessibilityLabel={dayLabel(d)}
                testID={prefix + "-" + d}
                accessibilityState={{ selected: d === value }}
                onPress={() => change(d)}
                style={{
                  width: "14.28%",
                  height: 39,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 12,
                  backgroundColor: value === d ? colors.limeSoft : "transparent",
                }}
              >
                <Text
                  style={{
                    color: d.slice(0, 7) === month.slice(0, 7) ? colors.text : colors.muted,
                    fontSize: 15,
                  }}
                >
                  {Number(d.slice(-2))}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

/** Keep creation and the short-lived Undo in reach even in a long list. */
export const controls = StyleSheet.create({
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  page: { width: "100%", flex: 1, alignSelf: "center", maxWidth: 850, minHeight: 0 },
  pageTitle: { fontSize: 28, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { fontSize: 15, lineHeight: 21 },
  row: { flexDirection: "row", gap: 10, alignItems: "center" },
});
const styles = StyleSheet.create({
  menu: {
    width: "92%", maxWidth: 306, maxHeight: "94%", borderRadius: 20,
    borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 1,
  },
  sheet: {
    width: "100%",
    maxWidth: 510,
    maxHeight: "98%",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    paddingBottom: 4,
  },
  sheetTitle: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingLeft: 21,
    paddingRight: 10,
  },
  choice: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 37,
    gap: 6,
  },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    minHeight: 48,
    paddingVertical: 7,
    borderRadius: 14,
    paddingHorizontal: 6,
  },
  field: {
    width: "100%",
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
    lineHeight: 21,
    borderRadius: 12,
    borderWidth: 0,
  },
});
