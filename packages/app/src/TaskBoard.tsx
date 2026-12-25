import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, StyleSheet, Text, View } from "react-native";
import { betweenCards, compareCards } from "./board-order";
import { Pressable, pointerStyle, Icon, IconButton, useDesktop, useListAction, webA11y } from "./Ui";
import { Action, controls } from "./Controls";
import { SwipeScrollView } from "./SwipeActions";
import { TaskActions } from "./PlanActions";
import { deadline, TaskCheck } from "./TaskProperties";
import { taskStates, type TaskStatus } from "./task-pages";
import { useDragSurface } from "./DragSurface";
import type { Task, TaskPatch } from "./library";
import { desktopPanel, type AppColors } from "./theme";
import { useReducedMotion } from "./useReducedMotion";

const statuses = Object.keys(taskStates) as TaskStatus[];
const gap = 12;
const inset = 16;

type Destination = { status: TaskStatus; before?: string };
function Slot({ height, colors, reduce }: { height: number; colors: AppColors; reduce: boolean }) {
  const size = useRef(new Animated.Value(reduce ? height : 0)).current;
  useEffect(() => {
    const animation = Animated.timing(size, { toValue: height, duration: reduce ? 0 : 125, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [height, size, reduce]);
  return <Animated.View testID="board-drop-slot" pointerEvents="none" style={{
    height: size, borderRadius: 10, borderWidth: 1, borderStyle: "dashed", borderColor: colors.accent,
    backgroundColor: colors.limeSoft,
  }} />;
}

export function TaskBoard({ tasks, colors, today, add, open, edit, update, showColumn, remember }: {
  remember: (status: TaskStatus) => void;
  showColumn?: { status: TaskStatus };
  tasks: Task[];
  colors: AppColors;
  today: string;
  add: (status: TaskStatus) => void;
  open: (task: Task) => void;
  edit: (task: Task) => void;
  update: (task: Task, patch: TaskPatch) => void;
}) {
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const [limits, setLimits] = useState({ todo: 30, doing: 30, done: 30 });
  const desktop = useDesktop();
  // Leave the full status, count and add button legible at the split.
  const narrow = width < 716;
  const gutter = desktop ? 28 : inset;
  const reduce = useReducedMotion();
  // A small Mac window should still show the next drop target. A phone
  // leaves just enough of it visible to signal horizontal navigation.
  const column = narrow
    ? desktop ? Math.max(178, Math.floor((width - 2 * gutter - gap) / 2)) : Math.floor(width * .79)
    : (width - 2 * gutter - 2 * gap) / 3;
  const compactHeading = desktop && column < 214;
  const stride = column + gap;
  const groups = useMemo(() => {
    const result: Record<TaskStatus, Task[]> = { todo: [], doing: [], done: [] };
    for (const task of tasks) result[task.status].push(task);
    for (const status of statuses) result[status].sort(compareCards);
    return result;
  }, [tasks]);
  const dragging = useRef<Task | null>(null);
  const surface = useDragSurface<Destination>({
    colors, horizontal: true,
    renderPreview() {
      const task = dragging.current;
      if (!task) return;
      return (
        <View style={[s.cardBody, { paddingTop: 12, paddingLeft: 13, paddingRight: 10, gap: 12, overflow: "hidden" }]}>
          <Icon name={task.checked ? "circle-check" : "square"} size={18} color={colors.muted} />
          <View style={{ flex: 1, gap: 5 }}>
            <Text numberOfLines={4} style={[s.title, { flex: undefined, color: colors.text },
              desktop && { fontSize: 14, lineHeight: 20, fontWeight: "600", paddingRight: 18 }]}>{task.text}</Text>
            {!!task.excerpt && <Text numberOfLines={2} style={[s.detail, { color: colors.muted }]}>{task.excerpt}</Text>}
            {!!task.source && <Text numberOfLines={1} style={[s.detail, { color: colors.muted }]}>{task.source}</Text>}
            {!!task.relation && <Text numberOfLines={1} style={[s.detail, { color: colors.muted }]}>{task.relation}</Text>}
            {!!task.date && <Text style={{ color: colors.muted, fontSize: 13 }}>{deadline(task.date, today)}</Text>}
          </View>
        </View>
      );
    },
    hit(source, point, boxes) {
      const task = dragging.current;
      if (!task || task.key !== source) return;
      for (const status of statuses) {
        const box = boxes.get(status);
        if (!box || point.x < box.x - gap / 2 || point.x > box.x + box.width + gap / 2) continue;
        const rows = groups[status].filter(t => t.key !== source);
        const before = rows.find(row => {
          // A manual move must not silently pin or unpin a card.
          if (row.pinned !== task.pinned) return task.pinned;
          const card = boxes.get(row.key);
          return !card || point.y < card.y + card.height / 2;
        })?.key;
        if (task.status === status && groups[status][groups[status].findIndex(t => t.key === source) + 1]?.key === before)
          return;
        return { key: status + ":" + (before ?? ""), caption: taskStates[status], value: { status, before } };
      }
    },
    commit(source, { status, before }) {
      const task = dragging.current;
      if (!task || task.key !== source) return;
      const rows = groups[status].filter(t => t.key !== source);
      const at = before ? rows.findIndex(t => t.key === before) : rows.length;
      if (at < 0) return;
      const left = rows[at - 1], right = rows[at];
      const boardRank = betweenCards(left?.pinned === task.pinned ? left : undefined,
        right?.pinned === task.pinned ? right : undefined);
      if (!boardRank) return;
      update(task, { ...(task.status !== status && { status }), boardRank });
      goTo(statuses.indexOf(status));
    },
  });
  const currentColumn = useRef(0);
  const mark = useListAction((index: number) => {
    currentColumn.current = index;
    setPage(index);
    remember(statuses[index]);
  });
  const goTo = useListAction((index: number, animate: boolean = true) => {
    mark(index);
    if (!narrow) return;
    const end = 2 * gutter + 3 * column + 2 * gap - width;
    surface.scroll.current?.scrollTo({ x: Math.min(index * stride, end), animated: animate && !reduce });
  });
  // Recalculate the offset on resize. The selected column, not its old pixel
  // offset, must survive widening the window and then narrowing it again.
  const shown = useRef<typeof showColumn>(undefined);
  useEffect(() => {
    if (!width) return;
    const requested = showColumn && shown.current !== showColumn;
    const index = requested ? statuses.indexOf(showColumn.status) : currentColumn.current;
    const frame = requestAnimationFrame(() => {
      shown.current = showColumn;
      goTo(index, !!requested);
    });
    return () => cancelAnimationFrame(frame);
  }, [width, desktop, showColumn, goTo]);
  function card(task: Task) {
    const late = !!task.date && task.date < today && !task.checked;
    const source = surface.active?.source === task.key;
    const drag = surface.drag(task.key, task.text);
    return (
      <View key={task.key} ref={surface.anchor(task.key)} collapsable={false} testID={"card-" + task.key} style={[
        s.card,
        desktop && { borderRadius: 9, borderWidth: 1 },
        {
          backgroundColor: source ? colors.limeSoft : desktop && desktopPanel(colors) === colors.surface ? colors.tool : colors.surface,
          borderColor: source ? colors.accent : colors.line,
          opacity: source && surface.active?.moving ? .19 : 1,
        },
      ]}>
        <TaskActions colors={colors} task={task} open={() => open(task)}
          edit={() => edit(task)} update={patch => update(task, patch)}
          drag={{ ...drag, start: point => { dragging.current = task; drag.start(point); },
            finish: commit => { drag.finish(commit); dragging.current = null; } }}>
          {(control, canTap) => (
            <View style={s.cardBody}>
              <TaskCheck task={task} colors={colors} testID={"board-check-" + task.key}
                onPress={() => { if (canTap()) update(task, { checked: !task.checked }); }} />
              <Pressable {...control} accessibilityRole="button" accessibilityLabel={"Открыть задачу " + task.text}
                testID={"board-task-" + task.key}
                style={({ pressed }) => [s.open, desktop && { gap: 4, paddingRight: 9, ...pointerStyle(source && surface.active?.moving ? "grabbing" : "grab") }, { opacity: pressed && !source ? .6 : 1 }]}>
                <View style={[controls.row, { alignItems: "flex-start", gap: 6 }, desktop && { paddingRight: 20 }]}>
                  <Text numberOfLines={4} style={[s.title, desktop && { fontSize: 14, lineHeight: 20, fontWeight: "600" }, {
                    color: task.checked ? colors.muted : colors.text, textDecorationLine: task.checked ? "line-through" : "none",
                  }]}>{task.text}</Text>
                  {task.pinned && <Icon name="pin" size={15} color={colors.accent} />}
                </View>
                {!!task.excerpt && <Text numberOfLines={2} style={[s.detail, { color: colors.muted }]}>{task.excerpt}</Text>}
                {!!task.source && (
                  <View style={[controls.row, { gap: 5 }]}>
                    <Icon name="file" size={13} color={colors.muted} />
                    <Text numberOfLines={1} style={[s.detail, { color: colors.muted, flexShrink: 1 }]}>{task.source}</Text>
                  </View>
                )}
                {!!task.relation && <Text numberOfLines={2} style={[s.detail, { color: colors.muted }]}>{task.relation}</Text>}
                {!!task.date && (
                  <View style={[controls.row, { gap: 5, marginTop: 3 }]}>
                    <Icon name="calendar" size={14} color={late ? colors.danger : colors.muted} />
                    <Text style={{ color: late ? colors.danger : colors.muted, fontSize: 13, fontWeight: "500" }}>
                      {deadline(task.date, today)}
                    </Text>
                  </View>
                )}
              </Pressable>
            </View>
          )}
        </TaskActions>
      </View>
    );
  }
  return (
    <View style={s.board} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {narrow && !desktop && width > 0 && (
        <View style={s.tabs}>
          {statuses.map((status, index) => (
            <Pressable key={status} accessibilityRole="button" testID={"jump-" + status}
              accessibilityLabel={taskStates[status] + ", " + groups[status].length}
              accessibilityState={{ selected: page === index }} {...webA11y({ pressed: page === index })}
              onPress={() => goTo(index)}
              style={({ pressed }) => [s.tab, { opacity: pressed ? .55 : 1 }]}>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.85}
                style={{ color: page === index ? colors.text : colors.muted, fontSize: width < 360 ? 12 : 13,
                  fontWeight: "500", flexShrink: 1 }}>
                {taskStates[status]}
              </Text>
              <Text testID={"board-count-" + status} style={{ color: colors.muted, fontSize: 12 }}>{groups[status].length}</Text>
              <View style={[s.underline, { backgroundColor: page === index ? colors.accent : colors.line }]} />
            </Pressable>
          ))}
        </View>
      )}
      <View style={s.board} ref={surface.view} collapsable={false}>
        {width > 0 && (
          <SwipeScrollView horizontal ref={surface.scroll} {...surface.scrollProps} testID="tasks-board"
            scrollEnabled={narrow} bounces={narrow} showsHorizontalScrollIndicator={desktop && narrow}
            decelerationRate="fast" snapToInterval={narrow && !desktop ? stride : undefined}
            style={[s.board, Platform.OS === "web" && narrow && !desktop && ({ scrollSnapType: surface.active ? "none" : "x proximity" } as never)]}
            contentContainerStyle={[s.columns, { paddingHorizontal: gutter }]}
            onScroll={event => {
              surface.scrollProps.onScroll?.(event);
              if (!narrow || surface.active) return;
              // A viewport change clamps the old scroll offset before onLayout
              // reports the new width. Never mistake that event for a swipe.
              const { layoutMeasurement, contentSize, contentOffset } = event.nativeEvent;
              const end = 2 * gutter + 3 * column + 2 * gap - width;
              if (Math.abs(layoutMeasurement.width - width) > 1 ||
                  Math.abs(contentSize.width - width - end) > 2) return;
              const offset = contentOffset.x;
              const next = desktop ? (offset >= end / 2 ? 2 : 0) :
                offset >= (stride + end) / 2 ? 2 : offset < stride / 2 ? 0 : 1;
              if (next !== currentColumn.current) mark(next);
            }}>
            {statuses.map((status, index) => {
              const rows = groups[status];
              const target = surface.active?.target?.value;
              const over = target?.status === status;
              const visible = rows.slice(0, limits[status]);
              const at = over && target.before ? visible.findIndex(t => t.key === target.before) : -1;
              const cards = visible.map(card);
              if (over) cards.splice(at < 0 ? cards.length : at, 0,
                <Slot key="drop-placeholder" reduce={reduce} height={surface.active!.box!.height} colors={colors} />);
              return (
                <View key={status} ref={surface.anchor(status)} collapsable={false}
                  testID={"column-" + status}
                  style={[s.column, desktop && { borderRadius: 12 }, { width: column, backgroundColor: desktop ? desktopPanel(colors) : colors.sidebar,
                    borderColor: over ? colors.accent : "transparent" },
                    Platform.OS === "web" && narrow && ({ scrollSnapAlign: index === 2 ? "end" : "start", scrollMarginInline: inset } as never)]}>
                  {(!narrow || desktop) && <View style={[s.heading, desktop && { minHeight: 42, paddingRight: 6 },
                    compactHeading && { paddingLeft: 9, paddingRight: 4, gap: 3 }]}>
                    {!compactHeading && (status === "done" ? <Icon name="circle-check" color={colors.accent} size={16} /> :
                      <View style={{ borderColor: status === "doing" ? colors.link : colors.muted,
                        borderRadius: 7, borderWidth: 1.5, width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                        {status === "doing" && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.link }} />}
                      </View>)}
                    <Text numberOfLines={1} style={{ color: colors.text, marginRight: 1, fontSize: compactHeading ? 13 : desktop ? 14 : 15,
                      letterSpacing: -.2, fontWeight: "600", flexShrink: 1 }}>{taskStates[status]}</Text>
                    <Text testID={"board-count-" + status} style={{ color: colors.muted, fontSize: 13 }}>{rows.length}</Text>
                    <View style={{ flex: 1 }} />
                    <IconButton compact={desktop} name="plus" label={"Новая задача · " + taskStates[status]} testID={"board-add-" + status}
                      colors={colors} onPress={() => add(status)} />
                  </View>}
                  <SwipeScrollView style={s.board} testID={"cards-" + status} keyboardShouldPersistTaps="handled"
                    contentContainerStyle={[s.cards, narrow && !desktop && { paddingTop: 9 }]} keyboardDismissMode="on-drag">
                    {cards}
                    {rows.length > limits[status] && <Action label="Показать ещё" colors={colors}
                      onPress={() => setLimits(previous => ({ ...previous, [status]: previous[status] + 30 }))} />}
                    {(!rows.length || narrow || desktop) && (
                      <Pressable accessibilityRole="button" testID={narrow && !desktop ? "board-add-" + status : undefined}
                        accessibilityLabel={"Добавить · " + taskStates[status]}
                        onPress={() => add(status)}
                        style={({ pressed }) => [s.placeholder, { opacity: pressed ? .6 : 1, borderColor: over ? colors.accent : colors.line },
                          !!rows.length && { minHeight: 44, borderWidth: 0 }]}>
                        <Icon name="plus" size={16} color={colors.muted} />
                        <Text style={{ color: colors.muted, fontSize: 14 }}>Добавить</Text>
                      </Pressable>
                    )}
                  </SwipeScrollView>
                </View>
              );
            })}
          </SwipeScrollView>
        )}
        {desktop && narrow && width > 0 && !surface.active && (
          <Pressable accessibilityRole="button" testID={page === 0 ? "next-columns" : "previous-columns"}
            accessibilityLabel={page === 0 ? "Показать готовые задачи" : "Показать задачи к выполнению"}
            onPress={() => goTo(page === 0 ? 2 : 0)}
            style={({ pressed }) => [s.arrow, page === 0 ? { right: 0 } : { left: 0 },
              { backgroundColor: pressed ? colors.tool : "transparent" }]}>
            <Icon name="chevron-right" size={18} rotate={page === 0 ? 0 : 180} color={colors.text} />
          </Pressable>
        )}
        {surface.overlay}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  board: { flex: 1, minHeight: 0, minWidth: 0 },
  arrow: { position: "absolute", width: 28, height: 42, borderRadius: 8, top: 0, alignItems: "center", justifyContent: "center" },
  tabs: { flexDirection: "row", marginHorizontal: inset, marginBottom: 10, gap: 5 },
  // Measure each label and its count first, then share the remaining width.
  // A fixed split clips “К выполнению” at 320 pt once the count reaches 10.
  tab: { flexGrow: 1, flexShrink: 1, minHeight: 44, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 },
  underline: { height: 2, borderRadius: 2, position: "absolute", bottom: 1, left: 0, right: 0 },
  columns: { paddingHorizontal: inset, paddingBottom: 14, gap, alignItems: "stretch" },
  column: { borderWidth: 1, borderRadius: 17, overflow: "hidden" },
  heading: { flexDirection: "row", alignItems: "center", paddingLeft: 13, gap: 6, minHeight: 50 },
  cards: { paddingHorizontal: 8, paddingBottom: 16, gap: 8 },
  card: { borderRadius: 13, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  cardBody: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 2 },
  open: { minHeight: 44, minWidth: 0, flex: 1, gap: 5, paddingTop: 11, paddingRight: 12, paddingBottom: 12 },
  title: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: "500" },
  detail: { fontSize: 13, lineHeight: 18 },
  placeholder: { borderRadius: 12, minHeight: 60, borderWidth: 1, borderStyle: "dashed", alignItems: "center",
    justifyContent: "center", flexDirection: "row", gap: 5 },
});
