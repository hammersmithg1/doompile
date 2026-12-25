import { ScrollView, Text, View } from "react-native";
import { commandKey, Icon, Pressable, useHover } from "./Ui";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";

// A placeholder for the tab strip only. This key is never passed to storage,
// the router, the note editor, or the list of retained documents.
export const newTab = { noteId: "new", title: "Новая вкладка", daily: false };

function Entry({ label, detail, name, onPress, colors, testID, primary }: {
  label: string;
  detail?: string;
  name: Parameters<typeof Icon>[0]["name"];
  onPress: () => void;
  colors: AppColors;
  testID: string;
  primary?: boolean;
}) {
  const { hovered, ...hover } = useHover();
  return (
    <Pressable {...hover} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, borderRadius: 10, minHeight: primary ? 54 : 44,
        backgroundColor: hovered || pressed ? colors.tool : "transparent",
      })}>
      <View style={{
        width: 32, height: 32, justifyContent: "center", alignItems: "center", borderRadius: 9,
        backgroundColor: primary ? colors.lime : "transparent",
      }}>
        <Icon name={name} size={primary ? 20 : 18} color={primary ? colors.onLime : colors.muted} />
      </View>
      <Text numberOfLines={1} style={{ color: colors.text, flex: 1, fontSize: 15, fontWeight: primary ? "600" : "400" }}>{label}</Text>
      {!!detail && <Text numberOfLines={1} style={{ color: colors.muted, maxWidth: "32%", fontSize: 13 }}>{detail}</Text>}
    </Pressable>
  );
}

export function NewTabPage({ notes, colors, select, search, create }: {
  notes: NoteSummary[];
  colors: AppColors;
  select: (id: string) => void;
  search: () => void;
  create: () => void;
}) {
  const recent = notes.filter(n => n.title.trim() && !n.dailyDate && !n.taskOnly && !n.person && !n.sourceTask)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  return (
    <ScrollView testID="desktop-start-page" keyboardShouldPersistTaps="handled" contentContainerStyle={{
      flexGrow: 1, paddingHorizontal: 32, paddingVertical: 36, alignItems: "center",
    }}>
      <View style={{ width: "100%", maxWidth: 560, gap: 2, marginVertical: "auto" }}>
        <Text accessibilityRole="header" style={{
          fontSize: 27, fontWeight: "700", color: colors.text, letterSpacing: -.6, paddingHorizontal: 10, marginBottom: 18,
        }}>Новая вкладка</Text>
        <Entry name="plus" label="Создать заметку" testID="start-create" colors={colors} onPress={create} primary />
        <Entry name="search" label="Поиск по заметкам" detail={commandKey + " K"} testID="start-search" colors={colors} onPress={search} />
        {recent.length > 0 && (
          <>
            <Text accessibilityRole="header" style={{
              color: colors.muted, fontSize: 13, fontWeight: "500", paddingTop: 22, marginTop: 18,
              borderTopColor: colors.line, borderTopWidth: 1, paddingHorizontal: 10, marginBottom: 4,
            }}>Недавние</Text>
            {recent.map(note => (
              <Entry key={note.id} name={note.task ? "circle-check" : note.meeting ? "calendar" : "file"}
                label={note.title} detail={note.parentId ? notes.find(n => n.id === note.parentId)?.title : undefined}
                testID={"start-recent-" + note.id} colors={colors} onPress={() => select(note.id)} />
            ))}
          </>
        )}
      </View>
    </ScrollView>
  );
}
