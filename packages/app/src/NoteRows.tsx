import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Pressable, pointerStyle, hint, Icon, webA11y } from "./Ui";
import { useDragSurface } from "./DragSurface";
import { libraryOutline } from "./library";
import { NoteActions, type NoteCommands } from "./NoteActions";
import type { NoteDrop } from "./note-order";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";

const title = (note: NoteSummary) => note.title.trim() || "Без названия";
type Section = "all" | "favorites" | "recent";

export function useNoteRows({
  notes, expansion, colors, commands, select, toggle, desktop, selected,
}: {
  notes: NoteSummary[];
  expansion: ReadonlyMap<string, boolean>;
  colors: AppColors;
  commands: NoteCommands;
  select: (id: string) => void;
  toggle: (id: string, open: boolean) => void;
  desktop?: boolean;
  selected?: string | null;
}) {
  const outline = useMemo(() => libraryOutline(notes, expansion), [notes, expansion]);
  const { entries, ordinary, branches, collapsed } = outline;
  const index = useMemo(() => new Map(ordinary.map(note => [note.id, note])), [ordinary]);
  const [failed, setFailed] = useState(false);
  const surface = useDragSurface<NoteDrop>({
    colors,
    hit(source, point, boxes) {
      for (const [key, box] of boxes) {
        const y = (point.y - box.y) / box.height;
        if (y < 0 || y > 1) continue;
        if (key === "root") return { key, caption: "В начало списка", value: { position: "root" } };
        const [section, targetId] = key.split(":");
        const target = index.get(targetId);
        if (!target || targetId === source) return;
        // Recents and Favorites are shortcuts. Only My notes has a manual order.
        const position = section !== "all" ? "inside" : y < .3 ? "before" : y > .7 ? "after" : "inside";
        const visited = new Set([source]);
        for (let id = position === "inside" ? targetId : target.parentId; id; id = index.get(id)?.parentId) {
          if (visited.has(id)) return;
          visited.add(id);
        }
        const label = position === "inside" ? "Вложить в" : position === "before" ? "Выше" : "Ниже";
        return { key: key + ":" + position, caption: label + " «" + title(target) + "»", value: { targetId, position } };
      }
    },
    commit(source, target) {
      const ok = commands.place?.(source, target);
      setFailed(!ok);
      if (ok && target.position === "inside") toggle(target.targetId, true);
    },
  });
  const { active } = surface;
  const root = {
    ref: surface.anchor("root"),
    collapsable: false,
    style: active?.target?.key === "root" ? { backgroundColor: colors.limeSoft, borderRadius: 9 } : undefined,
  };
  const error = failed && (
    <Text accessibilityRole="alert" style={{ color: colors.danger, padding: 10 }}>
      Список изменился. Попробуй переместить заметку ещё раз.
    </Text>
  );
  function row(note: NoteSummary, depth = 0, section: Section = "all") {
    const tree = section === "all";
    const key = section + ":" + note.id;
    const branch = !!branches.get(note.id)?.length;
    const expanded = !collapsed.has(note.id);
    const current = selected === note.id;
    const source = active?.source === note.id;
    const target = active?.target?.key.startsWith(key + ":") ? active.target.value.position : undefined;
    const indent = Math.min(depth, desktop ? 6 : 5) * (desktop ? 12 : 18);
    const color = current || target ? colors.text : colors.muted;
    const backgroundColor = target === "inside" || (source && !active?.moving)
      ? colors.limeSoft : current ? colors.tool : "transparent";
    const disclosure = (canTap: () => boolean) => tree && branch ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(expanded ? "Свернуть " : "Развернуть ") + title(note)}
        accessibilityState={{ expanded }}
        {...webA11y({ expanded })}
        onPress={() => { if (canTap()) toggle(note.id, !expanded); }}
        style={({ pressed }) => ({
          width: desktop ? 22 : 44, minHeight: desktop ? 36 : 44, alignItems: "center",
          justifyContent: "center", backgroundColor: pressed ? colors.tool : "transparent", borderRadius: 8,
        })}
      >
        <Icon name="chevron-right" color={colors.muted} size={desktop ? 14 : 17} rotate={expanded ? 90 : 0} />
      </Pressable>
    ) : desktop ? <View style={{ width: 22 }} /> : null;
    return (
      <View key={note.id} ref={surface.anchor(key)} collapsable={false}
        testID={"tree-" + section + "-" + note.id}
        style={{ opacity: source && active?.moving ? .46 : 1 }}>
        <NoteActions note={note} colors={colors} commands={commands} open={() => select(note.id)}
          drag={commands.place ? surface.drag(note.id, title(note), key) : undefined}>
          {(control, canTap) => (
            <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 9, backgroundColor, paddingLeft: indent }}>
              {desktop && disclosure(canTap)}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={title(note)}
                accessibilityState={{ selected: current }}
                {...webA11y({ selected: current })}
                testID={(desktop && !tree ? "desktop-favorite-" : "note-") + note.id}
                {...control}
                {...(desktop && hint(title(note)))}
                style={({ pressed }) => ({
                  flexDirection: "row", flex: 1, minWidth: 0, alignItems: "center", gap: desktop ? 7 : 12,
                  minHeight: desktop ? 34 : 48, paddingVertical: 6, paddingRight: desktop ? 6 : 0,
                  opacity: pressed && !source ? .55 : 1,
                  ...(desktop && commands.place && pointerStyle(source && active?.moving ? "grabbing" : "grab")),
                })}
              >
                <Icon name={note.person ? "user" : branch ? "folder" : note.task ? "circle-check" :
                  note.meeting ? "calendar" : "file"} size={desktop ? 16 : 21} color={color} />
                <Text numberOfLines={desktop ? 1 : 2}
                  style={{ flex: 1, minWidth: 0, fontSize: desktop ? 14 : 17, lineHeight: desktop ? 20 : 23, color: colors.text }}>
                  {title(note)}
                </Text>
                {note.favorite && section !== "favorites" && <Icon name="pin" size={14} color={colors.accent} />}
              </Pressable>
              {!desktop && disclosure(canTap)}
            </View>
          )}
        </NoteActions>
        {(target === "before" || target === "after") && (
          <View pointerEvents="none" testID={"drop-" + target} style={{
            position: "absolute", left: indent, right: 3, height: 3, backgroundColor: colors.accent,
            borderRadius: 2, ...(target === "before" ? { top: 0 } : { bottom: 0 }),
          }} />
        )}
      </View>
    );
  }
  return { entries, ordinary, favorites: outline.favorites, surface, root, row, error };
}
