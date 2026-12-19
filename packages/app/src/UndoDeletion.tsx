import { createContext, useContext, useEffect, type ReactNode } from "react";
import { AccessibilityInfo, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { Icon } from "./Ui";
import type { AppColors } from "./theme";

const Undo = createContext<ReactNode>(null);

export function ListUndo() {
  return useContext(Undo);
}

export function UndoDeletion({
  colors, onUndo, message,
}: { colors: AppColors; onUndo?: () => void; message: string }) {
  const { width, fontScale } = useWindowDimensions();
  useEffect(() => {
    if (Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibility(message + ". Можно отменить в заголовке.");
    }
  }, [message]);
  return (
    <View accessibilityLiveRegion="polite">
      <Pressable
        testID="undo-delete"
        accessibilityRole="button"
        accessibilityLabel="Отменить удаление"
        accessibilityHint={message}
        onPress={onUndo}
        {...(Platform.OS === "web" && {
          onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
        })}
        style={({ pressed }) => ({
          minHeight: 44, minWidth: 44, paddingHorizontal: 6, alignItems: "center",
          justifyContent: "center", flexDirection: "row", gap: 5, opacity: pressed ? .55 : 1,
        })}
      >
        <Icon name="undo2" color={colors.accent} size={19} />
        {width >= 380 * fontScale && (
          <Text maxFontSizeMultiplier={1.2} style={{ color: colors.accent, fontWeight: "600", fontSize: 14 }}>Отменить</Text>
        )}
      </Pressable>
    </View>
  );
}

export const UndoSlot = Undo.Provider;
