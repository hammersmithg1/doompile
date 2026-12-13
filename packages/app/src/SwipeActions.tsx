import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Animated, PanResponder, Platform, StyleSheet, Text, View, type PressableProps } from "react-native";
import { haptic, Icon, IconButton, useListAction } from "./Ui";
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

const trigger = 82;
const horizontal = (dx: number, dy: number) => Math.abs(dx) >= 12 && Math.abs(dx) > Math.abs(dy) * 1.65;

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
  const [offset] = useState(() => new Animated.Value(0));
  const [side, setSide] = useState(0);
  const [hot, setHot] = useState(false);
  const [hover, setHover] = useState(false);
  const dragging = useRef(0);
  const armed = useRef(false);
  const suppress = useRef(0);
  const showMenu = useListAction(() => {
    if (disabled || dragging.current || Date.now() < suppress.current) return;
    haptic();
    suppress.current = Date.now() + 400;
    menu();
  });
  const move = useListAction((dx: number) => {
    if (disabled) return;
    const sign = dx > 0 ? 1 : -1;
    const action = sign === 1 ? right : left;
    const distance = action ? Math.abs(dx) : 0;
    const ready = distance >= trigger;
    if (armed.current !== ready) {
      if (ready) haptic();
      armed.current = ready;
      setHot(ready);
    }
    if (sign !== dragging.current) {
      dragging.current = sign;
      setSide(sign);
    }
    suppress.current = Date.now() + 350;
    offset.setValue(
      sign * Math.min(115, Math.min(distance, trigger) + Math.max(0, distance - trigger) * 0.19),
    );
  });
  const finish = useListAction((commit: boolean) => {
    const sign = dragging.current;
    if (!sign) return;
    const command = commit && !disabled && armed.current ? (sign > 0 ? right : left) : undefined;
    suppress.current = Date.now() + 350;
    armed.current = false;
    dragging.current = 0;
    setHot(false);
    Animated.timing(offset, { toValue: 0, duration: 145, useNativeDriver: Platform.OS !== "web" }).start(
      ({ finished }) => {
        if (finished && !dragging.current) setSide(0);
      },
    );
    command?.run();
  });
  const touchValid = useRef(false);
  const nativePan = useMemo(
    () =>
      Platform.OS !== "ios"
        ? null
        : PanResponder.create({
            onMoveShouldSetPanResponderCapture: (_, g) =>
              !disabled &&
              g.numberActiveTouches === 1 &&
              horizontal(g.dx, g.dy) &&
              Boolean(g.dx > 0 ? right : left),
            onPanResponderGrant: () => {
              touchValid.current = true;
              offset.stopAnimation();
            },
            onPanResponderMove: (_, g) => {
              if (!touchValid.current) return;
              if (g.numberActiveTouches > 1) {
                touchValid.current = false;
                finish(false);
              } else move(g.dx);
            },
            onPanResponderRelease: () => finish(touchValid.current),
            onPanResponderTerminate: () => finish(false),
          }),
    [disabled, Boolean(left), Boolean(right), move, finish],
  );
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const desktop = {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
  };
  const handlers =
    Platform.OS === "web"
      ? ({
          onPointerEnter: (e: React.PointerEvent) => {
            if (e.pointerType === "mouse") setHover(true);
          },
          onPointerLeave: () => {
            setHover(false);
            if (!dragging.current) pointer.current = null;
          },
          onContextMenu: (e: React.MouseEvent) => {
            if (disabled) return;
            e.preventDefault();
            showMenu();
          },
          onPointerDown: (e: React.PointerEvent) => {
            if (!e.isPrimary) {
              pointer.current = null;
              finish(false);
              return;
            }
            if (disabled || (!left && !right) || e.button !== 0) return;
            pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          },
          onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
            const start = pointer.current;
            if (!start || e.pointerId !== start.id) return;
            const dx = e.clientX - start.x,
              dy = e.clientY - start.y;
            if (!dragging.current) {
              if (Math.abs(dy) > 10 && !horizontal(dx, dy)) pointer.current = null;
              if (!horizontal(dx, dy) || !(dx > 0 ? right : left)) return;
              e.currentTarget.setPointerCapture?.(start.id);
            }
            move(dx);
          },
          onPointerCancel: () => {
            pointer.current = null;
            finish(false);
          },
          onLostPointerCapture: () => {
            pointer.current = null;
            finish(false);
          },
          onPointerUp: (e: React.PointerEvent) => {
            if (pointer.current?.id !== e.pointerId) return;
            pointer.current = null;
            finish(true);
          },
        } as unknown as ComponentProps<typeof View>)
      : Platform.OS === "macos"
        ? desktop
        : nativePan?.panHandlers;
  const action = side > 0 ? right : side < 0 ? left : null;
  const tray = hoverActions && hover && !disabled && !side;
  const canTap = () => !disabled && !dragging.current && Date.now() >= suppress.current;
  const control: RowControl = {
    onPress: () => {
      if (canTap()) open();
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
    <View {...handlers} style={[s.clip, Platform.OS === "web" && ({ touchAction: "pan-y" } as never)]}>
      {action && (
        <Animated.View
          pointerEvents="none"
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
          <Icon
            name={action.icon}
            size={hot ? 22 : 19}
            color={action.danger ? colors.danger : hot ? colors.onLime : colors.text}
          />
          <Text
            numberOfLines={1}
            style={{
              fontSize: 11,
              fontWeight: "600",
              color: action.danger ? colors.danger : hot ? colors.onLime : colors.text,
            }}
          >
            {action.hint}
          </Text>
        </Animated.View>
      )}
      <Animated.View style={{ transform: [{ translateX: offset }] }}>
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
    width: 76,
    justifyContent: "center",
    alignItems: "center",
    gap: 2,
    borderRadius: 13,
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
