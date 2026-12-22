import { useEffect, useMemo, useState } from "react";
import { NativeModules, Platform, Text, View } from "react-native";
import { Action, Choice, controls, Field, Sheet } from "./Controls";
import { haptic, Icon, useListAction } from "./Ui";
import { normalize, noteTree } from "./library";
import { noteURL } from "./note-link";
import type { MoveNote, NoteDrop } from "./note-order";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";

export function useCopyNoteLink(colors: AppColors) {
  const [copied, setCopied] = useState<{ fallback?: string }>();
  useEffect(() => {
    if (!copied || copied.fallback) return;
    const timer = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = useListAction(async (id: string) => {
    const url = Platform.OS === "web" ? window.location.origin + "/notes/" + id : noteURL(id);
    try {
      if (Platform.OS === "web") await navigator.clipboard.writeText(url);
      else await NativeModules.DPInbox.copyNoteLink(url);
      haptic();
      setCopied({});
    } catch {
      setCopied({ fallback: url });
    }
  });
  const receipt = copied && (copied.fallback ? (
    <Sheet title="Ссылка на заметку" colors={colors} close={() => setCopied(undefined)}>
      <Text style={{ color: colors.muted }}>Выдели и скопируй ссылку</Text>
      <Text selectable style={{ color: colors.text, fontSize: 16 }}>{copied.fallback}</Text>
    </Sheet>
  ) : (
    <View pointerEvents="none" style={[controls.row, { position: "absolute", bottom: 24, alignSelf: "center",
      borderRadius: 22, paddingHorizontal: 16, minHeight: 44, backgroundColor: colors.text }]}>
      <Icon name="check" size={18} color={colors.background} />
      <Text testID="note-link-copied" accessibilityRole="alert" style={{ color: colors.background }}>Ссылка скопирована</Text>
    </View>
  ));
  return { copy, receipt };
}

export function MoveNoteSheet({ note, notes, colors, move, close }: {
  note: NoteSummary;
  notes: NoteSummary[];
  colors: AppColors;
  move: MoveNote;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const [failed, setFailed] = useState(false);
  const { branches, targets } = useMemo(() => {
    const { branches, ordinary } = noteTree(notes, new Set());
    const excluded = new Set([note.id]);
    for (const id of excluded) for (const child of branches.get(id) ?? []) excluded.add(child.id);
    return { branches, targets: ordinary.filter(item => !excluded.has(item.id)) };
  }, [notes, note.id]);
  const peers = branches.get(note.parentId ?? null) ?? [];
  const at = peers.findIndex(item => item.id === note.id);
  const label = (item: NoteSummary) => item.title.trim() || "Без названия";
  const results = targets.filter(item => normalize(label(item)).includes(normalize(query)));
  const place = (drop: NoteDrop) => {
    if (move(note.id, drop)) close();
    else setFailed(true);
  };
  return (
    <Sheet title="Переместить" colors={colors} close={close}>
      <Text numberOfLines={2} style={[controls.subtitle, { color: colors.muted }]}>{label(note)}</Text>
      {failed && <Text accessibilityRole="alert" style={{ color: colors.danger }}>Список изменился. Выбери другое место.</Text>}
      {!query && (
        <>
          {at > 0 && <Action colors={colors} icon="arrow-up" label="На строку выше" testID="move-up"
            onPress={() => place({ targetId: peers[at - 1].id, position: "before" })} />}
          {at >= 0 && at + 1 < peers.length && <Action colors={colors} icon="arrow-down" label="На строку ниже" testID="move-down"
            onPress={() => place({ targetId: peers[at + 1].id, position: "after" })} />}
          {!!note.parentId && <Action colors={colors} icon="list-tree" label="В корень заметок" testID="move-root"
            onPress={() => place({ position: "root" })} />}
        </>
      )}
      <Field colors={colors} autoCorrect={false} accessibilityLabel="Найти родительскую заметку"
        placeholder="Вложить в заметку…" value={query} onChangeText={setQuery} />
      {results.slice(0, limit).map(item => (
        <Action key={item.id} colors={colors} icon="folder" label={label(item)} testID={"move-inside-" + item.id}
          onPress={() => place({ targetId: item.id, position: "inside" })} />
      ))}
      {!results.length && <Text style={{ color: colors.muted }}>Нет доступных заметок</Text>}
      {results.length > limit && <Choice colors={colors} label="Показать ещё" onPress={() => setLimit(n => n + 40)} />}
    </Sheet>
  );
}
