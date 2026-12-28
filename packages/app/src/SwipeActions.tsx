import {
  createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle,
  useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ComponentProps, type ReactNode,
} from "react";
import {
  Animated, Platform, ScrollView, StyleSheet, View,
  type PressableProps, type ScrollViewProps, type StyleProp, type ViewStyle,
} from "react-native";
import { Pressable, haptic, hint, Icon, useDesktop, useListAction, webA11y } from "./Ui";
import { ActiveHorizontalDrag, HorizontalScrollLock, useHorizontalDrag, type DragPoint, type RowDrag, type RowHold } from "./horizontal";
import { useReducedMotion } from "./useReducedMotion";
import { type AppColors } from "./theme";

type Command = {
  icon: ComponentProps<typeof Icon>["name"];
  label: string;
  hint: string;
  danger?: boolean;
  quick?: boolean;
} & ({ run: () => void; prepare?: never } | { prepare: () => () => void; run?: never });

function commandFor(action?: Command) {
  return action?.prepare ? action.prepare() : action?.run;
}
export type RowControl = Pick<
  PressableProps,
  | "onLongPress"
  | "delayLongPress"
  | "onAccessibilityAction"
  | "accessibilityActions"
  | "accessibilityHint"
  | "onPress"
>;

const width = 80;
// Far enough beyond a revealed button that inspection never performs an action.
const trigger = 132;
type Dismiss = () => void;
export const SwipeScope = createContext<{ exposed: MutableRefObject<Dismiss | null>; reduce: boolean; showMenus: boolean } | null>(null);

/** Only one row in the workspace can expose an action. */
export function SwipeGroup({ children, route }: { children: ReactNode; route: string }) {
  const reduce = useReducedMotion();
  const showMenus = useDesktop();
  const exposed = useRef<Dismiss | null>(null);
  const active = useRef<Dismiss | null>(null);
  const value = useMemo(() => ({ exposed, reduce, showMenus }), [reduce, showMenus]);
  useLayoutEffect(() => {
    active.current?.();
    exposed.current?.();
  }, [route]);
  return (
    <ActiveHorizontalDrag.Provider value={active}>
      <SwipeScope.Provider value={value}>{children}</SwipeScope.Provider>
    </ActiveHorizontalDrag.Provider>
  );
}

/** Call on sheet mount or when the visible day/week changes. */
export function useDismissSwipe(context?: string, enabled = true) {
  const active = useContext(ActiveHorizontalDrag);
  const exposed = useContext(SwipeScope)?.exposed;
  useLayoutEffect(() => {
    if (!enabled) return;
    active?.current?.();
    exposed?.current?.();
  }, [active, exposed, context, enabled]);
}

export type RowMenu = { held: boolean; point?: DragPoint };

// Capture the commands once, at the same time as the visible row. The
// finger may stay down while a background sync re-renders the workspace.
export function useRowMenu<T>(prepare: () => T) {
  const [menu, setMenu] = useState<(RowMenu & { actions: T })>();
  const close = () => setMenu(undefined);
  const show = (point?: DragPoint) => setMenu({ held: false, point, actions: prepare() });
  const onHold: RowHold = (phase, point) => {
    if (phase === "preview") setMenu({ held: true, point, actions: prepare() });
    else setMenu(previous => previous?.held
      ? phase === "release" ? { ...previous, held: false } : undefined
      : previous);
  };
  const run = (action: () => void) => {
    close();
    action();
  };
  return { menu, close, show, onHold, run };
}

// A descendant responder alone cannot keep an iOS UIScrollView from taking
// over during vertical drift. Lock only its owning scroll view after grant.
export const SwipeScrollView = forwardRef<ScrollView, ScrollViewProps>(function SwipeScrollView(props, ref) {
  const scroll = useRef<ScrollView>(null);
  const enabled = useRef(true);
  const owners = useRef(0);
  useImperativeHandle(ref, () => scroll.current!, []);
  useLayoutEffect(() => {
    enabled.current = props.scrollEnabled !== false;
    if (owners.current) scroll.current?.setNativeProps({ scrollEnabled: false });
  }, [props.scrollEnabled]);
  const exposed = useContext(SwipeScope)?.exposed;
  const outer = useContext(HorizontalScrollLock);
  const lock = useCallback(() => {
    const releaseOuter = outer?.();
    const node = scroll.current;
    if (++owners.current === 1) node?.setNativeProps({ scrollEnabled: false });
    return () => {
      releaseOuter?.();
      owners.current--;
      if (!owners.current && node === scroll.current) node?.setNativeProps({ scrollEnabled: enabled.current });
    };
  }, [outer]);
  return (
    <HorizontalScrollLock.Provider value={Platform.OS === "ios" ? lock : null}>
      <ScrollView directionalLockEnabled {...props} ref={scroll} onScrollBeginDrag={event => {
        exposed?.current?.();
        props.onScrollBeginDrag?.(event);
      }} />
    </HorizontalScrollLock.Provider>
  );
});

export function SwipeActions({
  colors,
  style,
  left,
  right,
  menu,
  onHold,
  menuLabel,
  menuID,
  menuButton = true,
  drag,
  revision,
  open,
  disabled,
  children,
}: {
  colors: AppColors;
  style?: StyleProp<ViewStyle>;
  left?: Command;
  right?: Command;
  menu?: (point?: DragPoint) => void;
  onHold?: RowHold;
  menuLabel?: string;
  menuID?: string;
  menuButton?: boolean;
  drag?: RowDrag;
  revision?: string;
  open: () => void;
  disabled?: boolean;
  children: (props: RowControl, canTap: () => boolean) => ReactNode;
}) {
  const group = useContext(SwipeScope);
  const [offset] = useState(() => new Animated.Value(0));
  const [side, setSide] = useState(0);
  const [hot, setHot] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [uncovered, setUncovered] = useState(false);
  const dragging = useRef(false);
  const lifted = useRef(false);
  const distance = useRef(0);
  const start = useRef(0);
  const direction = useRef(0);
  const opened = useRef(0);
  const armed = useRef(false);
  const suppress = useRef(0);
  const snapshot = useRef(revision);
  const revealed = useRef<(() => void) | undefined>(undefined);
  const settle = useListAction((sign: number) => {
    opened.current = sign;
    if (!sign) revealed.current = undefined;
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
  useLayoutEffect(() => {
    if (!dragging.current && !opened.current) return;
    if (disabled || revision !== snapshot.current || !(direction.current > 0 ? right : left)) {
      suppress.current = Date.now() + 300;
      close();
    }
  }, [revision, disabled, Boolean(left), Boolean(right), close]);
  const canTap = () => {
    if (disabled || lifted.current || dragging.current || Date.now() < suppress.current) return false;
    closeOthers();
    if (!opened.current) return true;
    close();
    return false;
  };
  const root = useRef<View>(null);
  const showMenu = useListAction((point?: DragPoint) => {
    if (!menu || !canTap()) return;
    haptic();
    suppress.current = Date.now() + 400;
    if (group?.showMenus && !point && root.current) {
      root.current.measure((_x, _y, width, height, x, y) => menu({ x: x + width - 18, y: y + height }));
    } else menu(group?.showMenus ? point : undefined);
  });
  const handlers = useHorizontalDrag({
    enabled: !disabled,
    onSecondary: menu ? showMenu : undefined,
    begin: () => {
      suppress.current = 0;
      snapshot.current = revision;
    },
    onHold: onHold && ((phase, point) => {
      if (phase === "preview") {
        closeOthers();
        if (opened.current) close();
      }
      onHold(!disabled && revision === snapshot.current ? phase : "cancel", point);
    }),
    lift: drag && {
      mouse: drag.mouse,
      start: point => {
        closeOthers();
        if (opened.current) close();
        lifted.current = true;
        drag.start(point);
      },
      move: drag.move,
      finish: commit => {
        lifted.current = false;
        drag.finish(commit && !disabled && revision === snapshot.current);
      },
    },
    moved: moving => { suppress.current = moving ? Infinity : Date.now() + 450; },
    canStart: dx => Platform.OS !== 'macos' && revision === snapshot.current && Boolean(opened.current || (dx > 0 ? right : left)),
    move: dx => {
      if (disabled || snapshot.current !== revision) return;
      if (!dragging.current) {
        closeOthers();
        if (group) group.exposed.current = close;
        offset.stopAnimation();
        dragging.current = true;
        start.current = opened.current;
        direction.current = start.current || Math.sign(dx);
        setUncovered(false);
      }
      // Crossing the origin closes the row. It cannot arm the other command.
      const sign = direction.current;
      const button = sign > 0 ? right : left;
      const amount = Math.max(0, (start.current ? width : 0) + sign * dx);
      distance.current = amount;
      const quick = button?.quick && !button.danger;
      const ready = Boolean(quick && amount >= trigger - (armed.current ? 14 : 0));
      if (armed.current !== ready) {
        if (ready) haptic();
        armed.current = ready;
        setHot(ready);
      }
      setSide(sign);
      const extra = Math.max(0, amount - width);
      const travel = Math.min(amount, width) + (quick ? 40 : 14) * (1 - Math.exp(-extra / 60));
      offset.setValue(sign * travel);
    },
    finish: (commit, speed) => {
      if (!dragging.current) return;
      const sign = direction.current;
      const amount = distance.current;
      const button = sign > 0 ? right : left;
      const forward = speed * sign;
      const valid = button && !disabled && revision === snapshot.current;
      const command = valid && commit && armed.current && button.quick && !button.danger && forward > -.55
        ? button.run : undefined;
      const hold = (amount >= 32 && forward > -.55) || (amount >= 20 && forward >= .55);
      const next = !commit ? start.current : hold ? sign : 0;
      // Capture the original command once, including the repository snapshot
      // used to confirm deletion. A re-render cannot retarget an exposed button.
      if (valid && next && !command && !start.current) revealed.current = commandFor(button);
      settle(command || !valid ? 0 : next);
      command?.();
    },
  });
  const desktop = {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
  };
  const shortcuts = Platform.OS === "web" ? {
    ...desktop,
    dataSet: { swipeRow: "" },
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onContextMenu: (e: React.MouseEvent) => {
      if (disabled || !menu) return;
      e.preventDefault();
      // Browsers can fire contextmenu on right button down or up. A true
      // secondary click is distinct from the touch-and-hold used to lift.
      if (onHold && (e.nativeEvent as PointerEvent).pointerType === "touch") return;
      if (!lifted.current && (!e.buttons || e.button === 2)) {
        e.stopPropagation();
        showMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : undefined);
      }
    },
    onKeyDownCapture: (e: React.KeyboardEvent) => {
      if (disabled) return;
      if (!dragging.current) suppress.current = 0;
      if (e.key === "Escape" && opened.current) {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (menu && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
        e.preventDefault();
        e.stopPropagation();
        showMenu();
      }
    },
  } as unknown as ComponentProps<typeof View> : Platform.OS === "macos" ? desktop : {};
  const action = side > 0 ? right : side < 0 ? left : null;
  const control: RowControl = {
    onPress: () => { if (canTap()) open(); },
    onLongPress: menu && !onHold && Platform.OS !== 'macos' ? () => showMenu() : undefined,
    delayLongPress: 415,
    accessibilityHint: !menu ? undefined : group?.showMenus ? "Щёлкните правой кнопкой для действий" : (drag ? "Удерживай для меню, затем тяни для перемещения" : "Удерживай, чтобы показать действия"),
    accessibilityActions: [
      ...(menu ? [{ name: "menu", label: menuLabel }] : []),
      ...(right ? [{ name: "right", label: right.label }] : []),
      ...(left && (!menu || left.run !== menu) ? [{ name: "left", label: left.label }] : []),
    ],
    onAccessibilityAction: ({ nativeEvent: { actionName } }) => {
      if (disabled || dragging.current) return;
      closeOthers();
      if (opened.current) close();
      if (actionName === "menu") menu?.();
      else if (actionName === "right") commandFor(right)?.();
      else if (actionName === "left") commandFor(left)?.();
    },
  };
  return (
    <View ref={root} {...handlers} {...shortcuts} style={[style, s.clip, Platform.OS === "web" && ({ touchAction: drag?.mouse === "both" ? "auto" : "pan-y", WebkitTouchCallout: "none", userSelect: onHold ? "none" : undefined } as never)]}>
      {action && (
        <Animated.View
          pointerEvents={uncovered ? "auto" : "none"}
          style={[
            s.band,
            hot && { width: width + 20 },
            side > 0 ? { left: 0 } : { right: 0 },
            {
              opacity: offset.interpolate({
                inputRange: [-58, 0, 58],
                outputRange: [1, 0, 1],
                extrapolate: "clamp",
              }),
              backgroundColor: action.danger ? colors.urgent : hot ? colors.lime : colors.limeSoft,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.label}
            accessibilityElementsHidden={!uncovered}
            importantForAccessibility={uncovered ? "auto" : "no-hide-descendants"}
            {...webA11y({ hidden: !uncovered })}
            disabled={!uncovered || disabled}
            testID={uncovered ? (side > 0 ? "swipe-right" : "swipe-left") : undefined}
            onPress={() => {
              if (disabled || side !== opened.current || dragging.current || revision !== snapshot.current) return;
              const run = revealed.current;
              haptic();
              close();
              run?.();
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
      <Animated.View style={[s.main, { transform: [{ translateX: offset }],
        backgroundColor: side ? colors.background : hover && group?.showMenus ? colors.tool : undefined,
        borderRadius: group?.showMenus ? 7 : 0 }]}>
        <View style={s.body}>{children(control, canTap)}</View>
        {menu && menuButton && group?.showMenus && (
          <View pointerEvents={!drag || hover || focused ? "auto" : "none"} style={[s.trailing,
            drag && { position: "absolute", right: 2, top: drag.mouse === "both" ? 5 : 2,
              height: 30, borderRadius: 6, backgroundColor: colors.tool },
            !hover && !focused && { opacity: 0 }]}>
            <Pressable
              testID={menuID}
              disabled={disabled}
              accessibilityLabel={menuLabel}
              accessibilityRole="button"
              {...hint(menuLabel ?? "Действия")}
              onPress={e => showMenu({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
              style={({ pressed }) => [s.menu, { backgroundColor: pressed ? colors.tool : "transparent" }]}
            >
              <Icon name="more-horizontal" size={17} color={hover ? colors.text : colors.muted} />
            </Pressable>
          </View>
        )}
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  clip: { overflow: "hidden", justifyContent: "center" },
  main: { flexDirection: "row", alignItems: "center" },
  body: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  trailing: { width: 30, minHeight: 30, alignSelf: "stretch", justifyContent: "center" },
  menu: { flex: 1, maxHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: 12 },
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
});
