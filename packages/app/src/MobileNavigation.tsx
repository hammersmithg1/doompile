import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import {
  Animated,
  Dimensions,
  Easing,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
} from "react-native";
import type { AppPage } from "./navigation";
import type { AppColors } from "./theme";
import { Icon, haptic, webA11y } from "./Ui";
import { useReducedMotion } from "./useReducedMotion";

export interface MobileNavigationProps {
  page: AppPage;
  onChange: (page: AppPage) => void;
  colors: AppColors;
  searchOpen: boolean;
  searchQuery: string;
  onSearchOpen: () => void;
  onSearchClose: () => void;
  onSearchChange: (query: string) => void;
}

const items = [
  { id: "notes", label: "Заметки", icon: "file" },
  { id: "daily", label: "Daily Inbox", icon: "inbox" },
  { id: "tasks", label: "Задачи", icon: "circle-check" },
] as const;
const duration = 240;
const easing = Easing.out(Easing.cubic);
// The bar has to change to its text-only layout in the same frame as the
// viewport. A deferred dimensions update can leave the old icon over the title.
const windowSize = () => Dimensions.get("window");
const subscribeSize = (update: () => void) => {
  const subscription = Dimensions.addEventListener("change", update);
  return () => subscription.remove();
};
const hidden = (value: boolean) => ({
  accessibilityElementsHidden: value,
  importantForAccessibility: value
    ? ("no-hide-descendants" as const)
    : ("auto" as const),
  ...webA11y({ hidden: value }),
  ...(Platform.OS === "web" ? { inert: value } : {}),
});

export function MobileNavigation({
  page,
  onChange,
  colors,
  searchOpen,
  searchQuery,
  onSearchOpen,
  onSearchClose,
  onSearchChange,
}: MobileNavigationProps) {
  const reduced = useReducedMotion();
  const { width, fontScale } = useSyncExternalStore(subscribeSize, windowSize, windowSize);
  const [measuredWidth, setBarWidth] = useState(Math.max(0, width - 32));
  // During rotation the last measured safe area can still be landscape-wide.
  // Allow the selected pill to shrink before onLayout reports the new width.
  const barWidth = Math.min(measuredWidth, Math.max(0, width - 32));
  const [revealed, setRevealed] = useState(page === "profile");
  // Mount the input in the opening commit. A busy WebKit can finish the
  // entire animation before a second render has attached its focus target.
  const [keepSearch, setKeepSearch] = useState(searchOpen);
  const pull = useRef(new Animated.Value(page === "profile" ? 56 : 0)).current;
  const search = useRef(new Animated.Value(searchOpen ? 1 : 0)).current;
  const selection = useRef(
    items.map((item) => new Animated.Value(page === item.id ? 1 : 0)),
  ).current;
  const input = useRef<TextInput>(null);
  const searchButton = useRef<View>(null);
  const crossed = useRef(false);
  const longPressed = useRef(false);
  const searchGeneration = useRef(0);
  const restoreSearchFocus = useRef(false);
  const latest = useRef({ revealed, reduced, searchOpen, page });
  latest.current = { revealed, reduced, searchOpen, page };

  const settleProfile = (open: boolean) => {
    setRevealed(open);
    latest.current.revealed = open;
    pull.stopAnimation();
    if (latest.current.reduced) pull.setValue(open ? 56 : 0);
    else
      Animated.spring(pull, {
        toValue: open ? 56 : 0,
        useNativeDriver: false,
        tension: 95,
        friction: 15,
        overshootClamping: true,
      }).start();
  };

  const showProfile = () => {
    haptic();
    settleProfile(true);
    Keyboard.dismiss();
    onChange("profile");
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, gesture) =>
          !latest.current.searchOpen && latest.current.page !== "profile" &&
          Math.abs(gesture.dx) > 12 &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
        onPanResponderGrant: () => {
          pull.stopAnimation();
          crossed.current = false;
        },
        onPanResponderMove: (_, gesture) => {
          const value = Math.max(
            0,
            Math.min(
              56,
              (latest.current.revealed ? 56 : 0) + gesture.dx * 0.55,
            ),
          );
          pull.setValue(value);
          if (value >= 48 && !crossed.current && !latest.current.revealed) {
            haptic();
            crossed.current = true;
          }
        },
        onPanResponderRelease: (_, gesture) => {
          settleProfile(
            latest.current.revealed ? gesture.dx > -55 : gesture.dx > 87,
          );
        },
        onPanResponderTerminate: () => settleProfile(latest.current.revealed),
      }),
    [pull],
  );

  useEffect(() => {
    const animations = selection
      .map((value, index) => {
        value.stopAnimation();
        const toValue = page === items[index].id ? 1 : 0;
        if (reduced) {
          value.setValue(toValue);
          return null;
        }
        return Animated.timing(value, {
          toValue,
          duration,
          easing,
          useNativeDriver: false,
        });
      })
      .filter((value): value is Animated.CompositeAnimation => value !== null);
    const animation = Animated.parallel(animations);
    animation.start();
    return () => animation.stop();
  }, [page, reduced, selection]);

  useEffect(() => {
    // The active profile owns a tab even when search temporarily covers it.
    // This also handles navigation from a device shortcut or an external URL.
    if (page === "profile") settleProfile(true);
    else if (latest.current.revealed) settleProfile(false);
  }, [page]);

  useEffect(() => {
    if (!reduced) return;
    pull.stopAnimation();
    pull.setValue(revealed ? 56 : 0);
  }, [pull, reduced, revealed]);

  useEffect(() => {
    const generation = ++searchGeneration.current;
    search.stopAnimation();
    if (searchOpen) {
      restoreSearchFocus.current = true;
      setKeepSearch(true);
      if (latest.current.page !== "profile") settleProfile(false);
    }
    const complete = () => {
      if (generation !== searchGeneration.current) return;
      if (searchOpen) input.current?.focus();
      else {
        setKeepSearch(false);
        if (Platform.OS === "web" && restoreSearchFocus.current)
          searchButton.current?.focus();
        restoreSearchFocus.current = false;
      }
    };
    if (reduced) {
      search.setValue(searchOpen ? 1 : 0);
      const frame = requestAnimationFrame(complete);
      return () => cancelAnimationFrame(frame);
    }
    const animation = Animated.timing(search, {
      toValue: searchOpen ? 1 : 0,
      duration,
      easing,
      useNativeDriver: false,
    });
    animation.start(({ finished }) => {
      if (finished) complete();
    });
    return () => animation.stop();
  }, [searchOpen, reduced, search]);

  useEffect(
    () => () => {
      pull.stopAnimation();
    },
    [pull],
  );

  const choose = (next: AppPage) => {
    Keyboard.dismiss();
    settleProfile(false);
    onChange(next);
  };
  const closeSearch = () => {
    Keyboard.dismiss();
    onSearchClose();
  };
  const closed = Animated.subtract(1, search);
  // Fade the labels before the moving magnifier would clip them. Keep
  // the icons visible until the expanding field reaches their positions.
  const labelOpacity = search.interpolate({
    inputRange: [0, 0.13], outputRange: [1, 0], extrapolate: "clamp",
  });
  const inputOpacity = search.interpolate({
    inputRange: [0.7, 1], outputRange: [0, 1], extrapolate: "clamp",
  });
  // While the profile is revealed, make room for the selected title before
  // its pill shrinks. Keep 48-point targets even on the narrowest phones.
  const available = Animated.subtract(Math.max(48, barWidth - 174), pull);
  const extra = Animated.subtract(available, 48);
  const titleWidth = Math.ceil(94 * fontScale);
  // Keep the entire Daily Inbox label between the icon and the right inset.
  const compact = barWidth < 174 + 41 + titleWidth + 34;
  const profileProgress = Animated.subtract(1, Animated.add(selection[0], Animated.add(selection[1], selection[2])));
  const profileWidth = Animated.add(pull, Animated.multiply(Animated.multiply(extra, profileProgress), Animated.divide(pull, 56)));
  // Page selection finishes before the wider profile pill settles. Reserve
  // room for the icon first, then reveal the text as the tab expands.
  const profileTitle = Animated.multiply(profileProgress, pull.interpolate({
    inputRange: [36, 56], outputRange: [0, 1], extrapolate: "clamp",
  }));
  const titleInset = pull.interpolate({ inputRange: [0, 40], outputRange: [41, 9], extrapolate: "clamp" });
  const titleRight = pull.interpolate({ inputRange: [0, 40], outputRange: [34, 9], extrapolate: "clamp" });
  const compactTitle = pull.interpolate({
    inputRange: [0, 40],
    outputRange: [1, 0],
    extrapolate: "clamp",
  });

  return (
    <View
      testID="nav-bar"
      accessible={false}
      accessibilityLabel="Навигация. Потяните вправо, чтобы открыть профиль"
      accessibilityActions={[{ name: "profile", label: "Открыть профиль" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "profile" && !searchOpen)
          showProfile();
      }}
      style={styles.container}
    >
      <View
        style={styles.bar}
        onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
      >
        <Animated.View
          {...pan.panHandlers}
          {...hidden(searchOpen)}
          pointerEvents={searchOpen ? "none" : "auto"}
          style={[styles.row, { opacity: closed }]}
        >
          <Animated.View
            {...hidden(!revealed || searchOpen)}
            pointerEvents={revealed && !searchOpen ? "auto" : "none"}
            style={{
              width: profileWidth,
              flexShrink: 1,
              paddingRight: Animated.divide(pull, 7),
              overflow: "hidden",
              opacity: pull.interpolate({
                inputRange: [0, 40],
                outputRange: [0, 1],
                extrapolate: "clamp",
              }),
            }}
          >
            <Pressable
              testID="nav-profile"
              disabled={!revealed || searchOpen}
              accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
              accessibilityLabel="Профиль"
              accessibilityState={{
                selected: page === "profile",
                disabled: !revealed || searchOpen,
              }}
              {...webA11y({
                selected: page === "profile",
                disabled: !revealed || searchOpen,
              })}
              onPress={() => {
                Keyboard.dismiss();
                onChange("profile");
              }}
              style={({ pressed }) => [
                styles.circle,
                { width: "100%", flexDirection: "row", overflow: "hidden" },
                {
                  backgroundColor:
                    page === "profile" ? colors.limeSoft : colors.surface,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Icon name="user" color={colors.text} />
              {barWidth >= 260 + titleWidth && page === "profile" &&
                <Animated.View style={{ opacity: Animated.multiply(profileTitle, labelOpacity), overflow: "hidden",
                  width: Animated.multiply(profileTitle, titleWidth) }}>
                  <Text accessible={false} numberOfLines={1} style={[styles.labelText, {
                    color: colors.text, width: titleWidth, paddingLeft: 8,
                  }]}>Профиль</Text>
                </Animated.View>}
            </Pressable>
          </Animated.View>
          <Pressable
            ref={searchButton}
            testID="nav-search"
            disabled={searchOpen}
            accessibilityRole="button"
            accessibilityLabel="Поиск"
            accessibilityHint={
              Platform.OS === "web"
                ? "Удерживайте или нажмите Shift+Enter, чтобы открыть профиль"
                : "Удерживайте, чтобы открыть профиль"
            }
            accessibilityState={{ expanded: searchOpen, disabled: searchOpen }}
            accessibilityActions={[
              { name: "profile", label: "Открыть профиль" },
            ]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "profile") showProfile();
            }}
            {...(Platform.OS === "web"
              ? {
                  "aria-keyshortcuts": "Shift+Enter",
                  onKeyDown: (event: KeyboardEvent) => {
                    if (event.key === "Enter" && event.shiftKey) {
                      event.preventDefault();
                      longPressed.current = true;
                      showProfile();
                    }
                  },
                }
              : {})}
            onPressIn={() => {
              longPressed.current = false;
            }}
            onLongPress={() => {
              longPressed.current = true;
              showProfile();
            }}
            onPress={() => {
              if (longPressed.current) return;
              onSearchOpen();
            }}
            style={({ pressed }) => [
              styles.circle,
              styles.gap,
              { backgroundColor: colors.surface, opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Icon name="search" color={colors.text} size={23} />
          </Pressable>
          {items.map((item, index) => {
            const active = page === item.id;
            const progress = selection[index];
            const pillWidth = Animated.add(
              48,
              Animated.multiply(extra, progress),
            );
            const titleOpacity = compact
              ? Animated.multiply(progress, compactTitle)
              : progress;
            return (
              <Animated.View
                key={item.id}
                style={{
                  width: pillWidth,
                  minWidth: 48,
                  flexShrink: 1,
                  marginRight: index < items.length - 1 ? 10 : 0,
                }}
              >
                <Pressable
                  testID={`nav-${item.id}`}
                  disabled={searchOpen}
                  accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
                  accessibilityLabel={item.label}
                  accessibilityState={{
                    selected: active,
                    disabled: searchOpen,
                  }}
                  {...webA11y({ selected: active, disabled: searchOpen })}
                  {...(Platform.OS === "web" && active && !compact ? { dataSet: { wideTab: "" } } : {})}
                  onPress={() => choose(item.id)}
                  style={({ pressed }) => [
                    styles.pill,
                    {
                      backgroundColor: active ? colors.limeSoft : colors.surface,
                      opacity: pressed ? 0.65 : 1,
                    },
                  ]}
                >
                  <Animated.View
                    style={{
                      position: "absolute",
                      left: compact
                        ? Animated.divide(Animated.subtract(pillWidth, 23), 2)
                        : progress.interpolate({
                            inputRange: [0, 1],
                            outputRange: [12.5, 14],
                          }),
                      opacity: compact
                        ? Animated.subtract(1, titleOpacity)
                        : Animated.subtract(1, Animated.multiply(progress, Animated.subtract(1, compactTitle))),
                    }}
                  >
                    <Icon name={item.icon} color={colors.text} size={23} />
                  </Animated.View>
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.label,
                      compact ? styles.compactLabel : { left: titleInset, right: titleRight },
                      { opacity: Animated.multiply(titleOpacity, labelOpacity) },
                    ]}
                  >
                    <Text
                      accessible={false}
                      numberOfLines={1}
                      style={[styles.labelText, { color: colors.text }]}
                    >
                      {item.label}
                    </Text>
                  </Animated.View>
                </Pressable>
              </Animated.View>
            );
          })}
        </Animated.View>
        {(searchOpen || keepSearch) && (
          <Animated.View
            testID="search-overlay"
            {...hidden(!searchOpen)}
            pointerEvents={searchOpen ? "auto" : "none"}
            style={[
              styles.search,
              {
                backgroundColor: colors.surface,
                width: Animated.add(
                  48,
                  Animated.multiply(Math.max(0, barWidth - 48), search),
                ),
                left: Animated.multiply(profileWidth, closed),
              },
            ]}
          >
            <View style={styles.searchIcon}>
              <Icon name="search" color={colors.text} size={23} />
            </View>
            <Animated.View style={[styles.searchContent, { opacity: inputOpacity }]}>
              <TextInput
                ref={input}
                testID="search-input"
                accessibilityLabel="Поиск по заметкам"
                placeholder={barWidth < 324 ? "Поиск" : "Поиск по заметкам"}
                placeholderTextColor={colors.muted}
                value={searchQuery}
                onChangeText={onSearchChange}
                editable={searchOpen}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                onKeyPress={(event) => {
                  if (event.nativeEvent.key === "Escape") closeSearch();
                }}
                style={[
                  styles.input,
                  { color: colors.text },
                  // RN's native style type omits CSS `none`; the enclosing
                  // search pill already communicates the focused mode.
                  Platform.OS === "web"
                    ? ({ outlineStyle: "none" } as unknown as TextStyle)
                    : undefined,
                ]}
              />
              {!searchQuery && (
                <Pressable testID="open-preferences" accessibilityRole="button" accessibilityLabel="Настройки"
                  disabled={!searchOpen} onPress={showProfile}
                  style={({ pressed }) => [styles.circle, { opacity: pressed ? .55 : 1 }]}>
                  <Icon name="settings" color={colors.muted} size={21} />
                </Pressable>
              )}
              <Pressable
                testID="search-close"
                accessibilityRole="button"
                accessibilityLabel="Закрыть поиск"
                disabled={!searchOpen}
                onPress={closeSearch}
                style={({ pressed }) => [
                  styles.circle,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Icon name="x" color={colors.text} size={21} />
              </Pressable>
            </Animated.View>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8 },
  bar: { height: 48, position: "relative" },
  row: { flexDirection: "row", alignItems: "center", height: 48 },
  circle: {
    width: 48,
    height: 48,
    minWidth: 48,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  gap: { marginRight: 10 },
  pill: {
    height: 48,
    width: "100%",
    borderRadius: 26,
    overflow: "hidden",
    justifyContent: "center",
  },
  label: { position: "absolute", left: 43, right: 43, alignItems: "center" },
  compactLabel: { left: 10, right: 10 },
  labelText: {
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
    maxWidth: "100%",
  },
  search: {
    position: "absolute",
    maxWidth: "100%",
    top: 0,
    height: 48,
    borderRadius: 26,
    flexDirection: "row",
    overflow: "hidden",
  },
  searchIcon: {
    width: 48,
    height: 48,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  searchContent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  input: {
    flex: 1,
    minWidth: 0,
    height: 48,
    fontSize: 16,
    paddingVertical: 0,
    paddingHorizontal: 0,
    backgroundColor: "transparent",
    borderWidth: 0,
    outlineWidth: 0,
  },
});
