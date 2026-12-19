import { createContext, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ComponentProps, type ReactNode } from "react";
import { Animated, Pressable, Platform, StyleSheet, View, type PressableProps } from "react-native";
import { haptic, Icon, IconButton, useListAction } from "./Ui";
import { useHorizontalDrag } from "./horizontal";
import { useReducedMotion } from "./useReducedMotion";
import type { AppColors } from "./theme";

type Command = {
  icon: ComponentProps<typeof Icon>["name"];
  label: string;
  hint: string;
  run: () => void;
  danger?: boolean;
};
type RowControl = Pick<
  PressableProps,
  | "onLongPress"
  | "delayLongPress"
  | "onAccessibilityAction"
  | "accessibilityActions"
  | "accessibilityHint"
  | "onPress"
  | "onFocus"
  | "onBlur"
>;

const width = 80;
const trigger = 92;
type Dismiss = () => void;
export const SwipeScope = createContext<{ exposed: MutableRefObject<Dismiss | null>; reduce: boolean } | null>(null);

/** Only one row in the workspace can expose an action. */
export function SwipeGroup({ children, route }: { children: ReactNode; route: string }) {
  const reduce = useReducedMotion();
  const exposed = useRef<Dismiss | null>(null);
  const value = useMemo(() => ({ exposed, reduce }), [reduce]);
  useEffect(() => { exposed.current?.(); }, [route]);
  return <SwipeScope.Provider value={value}>{children}</SwipeScope.Provider>;
}

/** Claim horizontal intent only. The list retains vertical scroll, including
 * diagonal flicks. Cancelling, reversing or losing the pointer never commits. */
export function SwipeActions({
  colors,
  left,
  right,
  menu,
  menuLabel,
  menuID,
  open,
  disabled,
  hoverActions = true,
  children,
}: {
  colors: AppColors;
  left?: Command;
  right?: Command;
  menu: () => void;
  menuLabel: string;
  menuID?: string;
  hoverActions?: boolean;
  open: () => void;
  disabled?: boolean;
  children: (props: RowControl, canTap: () => boolean) => ReactNode;
}) {
  const group = useContext(SwipeScope);
  const [offset] = useState(() => new Animated.Value(0));
  const [side, setSide] = useState(0);
  const [hot, setHot] = useState(false);
  const [hover, setHover] = useState(false);
  const [uncovered, setUncovered] = useState(false);
  const dragging = useRef(false);
  const distance = useRef(0);
  const start = useRef(0);
  const opened = useRef(0);
  const armed = useRef(false);
  const suppress = useRef(0);
  const settle = useListAction((sign: number) => {
    opened.current = sign;
    dragging.current = false;
    armed.current = false;
    setHot(false);
    setUncovered(!!sign);
    const toValue = sign * width;
    if (!sign && group?.exposed.current === close) group.exposed.current = null;
    if (group?.reduce) {
      offset.setValue(toValue);
      setSide(sign);
    } else {
      Animated.spring(offset, {
        toValue, useNativeDriver: Platform.OS !== "web",
        mass: .75, stiffness: 440, damping: 32, overshootClamping: true,
      }).start(({ finished }) => { if (finished && !dragging.current) setSide(sign); });
    }
  });
  const close = useListAction(() => settle(0));
  const closeOthers = () => {
    if (group?.exposed.current && group.exposed.current !== close) group.exposed.current();
  };
  useEffect(() => () => {
    if (group?.exposed.current === close) group.exposed.current = null;
    offset.stopAnimation();
  }, [group?.exposed, close, offset]);
  useEffect(() => {
    if (opened.current && (disabled || !(opened.current > 0 ? right : left))) close();
  }, [disabled, Boolean(left), Boolean(right), close]);
  const showMenu = useListAction(() => {
    if (disabled || dragging.current || Date.now() < suppress.current) return;
    haptic();
    closeOthers();
    if (opened.current) close();
    suppress.current = Date.now() + 400;
    menu();
  });
  const handlers = useHorizontalDrag({
    canStart: dx => !disabled && Boolean(opened.current || (dx > 0 ? right : left)),
    move: dx => {
      if (disabled) return;
      if (!dragging.current) {
        closeOthers();
        if (group) group.exposed.current = close;
        offset.stopAnimation();
        dragging.current = true;
        start.current = opened.current;
        setUncovered(false);
      }
      // A reverse drag first closes the exposed button. Crossing the centre
      // does not activate the opposite (possibly destructive) operation.
      const base = start.current;
      const travel = base ? base * Math.max(0, width + base * dx) : dx;
      const sign = Math.sign(travel);
      distance.current = (sign > 0 ? right : left) ? travel : 0;
      const amount = Math.abs(distance.current);
      const ready = amount >= trigger && (!base || amount >= width + 44);
      if (armed.current !== ready) {
        if (ready) haptic();
        armed.current = ready;
        setHot(ready);
      }
      setSide(sign);
      suppress.current = Date.now() + 300;
      offset.setValue(sign * Math.min(115, Math.min(amount, trigger) + Math.max(0, amount - trigger) * .19));
    },
    finish: (commit, speed) => {
      if (!dragging.current) return;
      const sign = Math.sign(distance.current);
      const amount = Math.abs(distance.current);
      const button = sign > 0 ? right : left;
      const command = commit && !disabled && armed.current ? button : undefined;
      const forward = speed * sign;
      const hold = (amount >= 32 && forward > -.55) || (amount >= 20 && forward >= .55);
      const next = !commit ? start.current : hold ? sign : 0;
      suppress.current = Date.now() + 240;
      settle(command || disabled || (!button && commit) ? 0 : next);
      command?.run();
    },
  });
  const desktop = {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
  };
  const hoverHandlers = Platform.OS === "web" ? {
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") setHover(true);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      setHover(false);
      (handlers.onPointerLeave as ((event: React.PointerEvent) => void) | undefined)?.(e);
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (disabled) return;
      e.preventDefault();
      showMenu();
    },
  } as unknown as ComponentProps<typeof View> : Platform.OS === "macos" ? desktop : {};
  const action = side > 0 ? right : side < 0 ? left : null;
  const tray = hoverActions && hover && !disabled && !side;
  const canTap = () => !disabled && !dragging.current && Date.now() >= suppress.current;
  const control: RowControl = {
    onPress: () => {
      if (!canTap()) return;
      closeOthers();
      if (opened.current) close();
      else open();
    },
    onLongPress: showMenu,
    delayLongPress: 415,
    accessibilityHint: "Удерживай, чтобы показать действия",
    accessibilityActions: [
      { name: "menu", label: menuLabel },
      ...(right ? [{ name: "right", label: right.label }] : []),
      ...(left ? [{ name: "left", label: left.label }] : []),
    ],
    onAccessibilityAction: ({ nativeEvent: { actionName } }) => {
      if (disabled) return;
      closeOthers();
      if (opened.current) close();
      if (actionName === "menu") menu();
      else if (actionName === "right") right?.run();
      else if (actionName === "left") left?.run();
    },
    ...(Platform.OS === "web"
      ? {
          onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            showMenu();
          },
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              showMenu();
            }
          },
        }
      : {}),
  };
  return (
    <View {...handlers} {...hoverHandlers} style={[s.clip, Platform.OS === "web" && ({ touchAction: "pan-y" } as never)]}>
      {action && (
        <Animated.View
          pointerEvents={uncovered ? "auto" : "none"}
          style={[
            s.band,
            side > 0 ? { left: 0 } : { right: 0 },
            {
              opacity: offset.interpolate({
                inputRange: [-58, 0, 58],
                outputRange: [1, 0, 1],
                extrapolate: "clamp",
              }),
              backgroundColor: action.danger ? colors.urgent : hot ? colors.lime : colors.tool,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.label}
            accessibilityElementsHidden={!uncovered}
            importantForAccessibility={uncovered ? "auto" : "no-hide-descendants"}
            disabled={!uncovered || disabled}
            testID={uncovered ? (side > 0 ? "swipe-right" : "swipe-left") : undefined}
            onPress={() => {
              if (disabled || side !== opened.current || dragging.current) return;
              close();
              action.run();
            }}
            style={({ pressed }) => [s.action, { opacity: pressed ? .6 : 1 }]}
          >
            <Icon
              name={action.icon}
              size={hot ? 22 : 19}
              color={action.danger ? colors.danger : hot ? colors.onLime : colors.text}
            />
            <Animated.Text
              numberOfLines={1}
              style={{
                opacity: offset.interpolate({
                  inputRange: [-width, 12 - width, width - 12, width],
                  outputRange: [1, 0, 0, 1],
                  extrapolate: "clamp",
                }),
                fontSize: 11,
                fontWeight: "600",
                color: action.danger ? colors.danger : hot ? colors.onLime : colors.text,
              }}
            >
              {action.hint}
            </Animated.Text>
          </Pressable>
        </Animated.View>
      )}
      <Animated.View style={{ transform: [{ translateX: offset }],
        backgroundColor: side ? colors.background : undefined }}>
        {children(control, canTap)}
      </Animated.View>
      {tray && (
        <View style={[s.tray, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          {right && (
            <IconButton
              style={s.hoverButton}
              name={right.icon}
              label={right.label}
              colors={colors}
              onPress={right.run}
            />
          )}
          {left && (
            <IconButton
              style={s.hoverButton}
              name={left.icon}
              label={left.label}
              colors={colors}
              onPress={left.run}
              iconColor={left.danger ? colors.danger : colors.muted}
            />
          )}
          <IconButton
            style={s.hoverButton}
            name="settings2"
            colors={colors}
            label={menuLabel}
            testID={menuID}
            onPress={menu}
          />
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  clip: { overflow: "hidden", justifyContent: "center" },
  band: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width,
    borderRadius: 13,
  },
  action: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 2,
  },
  hoverButton: { width: 31, height: 32, borderRadius: 10 },
  tray: {
    position: "absolute",
    right: 1,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
  },
});
