import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { agenticSearchProviders, type AgenticSearchControls } from "./agentic-search";
import type { AppColors } from "./theme";
import { Icon, webA11y } from "./Ui";
import { brandCopy } from "../../design/copy";

export function AgenticSearchSettings({
  controls,
  colors,
  onBack,
}: {
  controls: AgenticSearchControls;
  colors: AppColors;
  onBack: () => void;
}) {
  const disabled = controls.loading || controls.busy;
  return (
    <ScrollView testID="agentic-search-settings" contentContainerStyle={styles.content}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Назад в профиль"
        testID="agentic-search-back"
        onPress={onBack}
        style={({ pressed }) => [styles.back, { opacity: pressed ? 0.55 : 1 }]}
      >
        <Icon name="arrow-left" color={colors.text} size={20} />
        <Text style={[styles.backLabel, { color: colors.text }]}>Профиль</Text>
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{brandCopy.agenticSearch}</Text>
      <Text style={[styles.description, { color: colors.muted }]}>
        Куда отправлять поисковые запросы из адресной строки Safari.
      </Text>
      {controls.settingsLinkSupported !== false ? <>
        <Pressable
          testID="agentic-search-permissions"
          accessibilityRole="button"
          onPress={controls.onOpenSettings}
          style={({ pressed }) => [styles.permissions, { backgroundColor: colors.tool, opacity: pressed ? 0.55 : 1 }]}
        >
          <Icon name="settings" color={colors.text} size={20} />
          <Text style={[styles.permissionsLabel, { color: colors.text }]}>Разрешить в Safari</Text>
          <Icon name="arrow-up-right" color={colors.muted} size={18} />
        </Pressable>
        <Text style={[styles.permissionHelp, { color: colors.muted }]}>
          {controls.extensionEnabled === true ? "Разрешите доступ ко всем сайтам." : "Включите расширение и разрешите доступ ко всем сайтам."}
        </Text>
      </> : !controls.loading && (
        <Text style={[styles.permissionHelp, { color: colors.muted, marginTop: 20 }]}>
          Откройте настройки Safari → Расширения → Agentic Search и разрешите доступ ко всем сайтам.
        </Text>
      )}
      {controls.error && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.error, { color: colors.danger }]}>
          {controls.error}
        </Text>
      )}
      <View style={styles.sectionHeading}>
        <Text style={[styles.sectionLabel, { color: colors.muted }]}>Поисковая система</Text>
        {disabled && <ActivityIndicator size="small" color={colors.muted} />}
      </View>
      <View>
        {agenticSearchProviders.map((provider, index) => {
          const selected = controls.provider === provider.id;
          // RN macOS Fabric exposes radio as a disabled generic AX view.
          // A selectable button keeps native activation and the choice state.
          return (
            <Pressable
              key={provider.id}
              testID={`agentic-search-provider-${provider.id}`}
              accessibilityRole={Platform.OS === "macos" ? "button" : "radio"}
              accessibilityLabel={provider.label}
              accessibilityState={{ checked: selected, disabled, ...(Platform.OS === "macos" ? { selected } : {}) }}
              {...webA11y({ checked: selected, disabled })}
              disabled={disabled}
              onPress={() => controls.onChange(provider.id)}
              style={({ pressed }) => [
                styles.provider,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
                { opacity: pressed ? 0.55 : controls.loading ? 0.5 : 1 },
              ]}
            >
              <View style={styles.providerText}>
                <Text style={[styles.providerLabel, { color: colors.text }]}>{provider.label}</Text>
                {provider.id === "system" && (
                  <Text style={[styles.providerDescription, { color: colors.muted }]}>Без перенаправления</Text>
                )}
              </View>
              {selected && <Icon name="check" color={colors.accent} size={22} />}
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 28, paddingTop: 12, paddingBottom: 32, width: "100%", maxWidth: 700, alignSelf: "center" },
  back: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, alignSelf: "flex-start" },
  backLabel: { fontSize: 15 },
  title: { fontSize: 30, fontWeight: "700", marginTop: 9 },
  description: { fontSize: 15, lineHeight: 22, marginTop: 10 },
  sectionHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 40, marginTop: 18 },
  sectionLabel: { fontSize: 13 },
  provider: { minHeight: 51, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: 14 },
  providerText: { flex: 1, gap: 3 },
  providerLabel: { fontSize: 17, lineHeight: 23 },
  providerDescription: { fontSize: 13, lineHeight: 18 },
  permissions: { flexDirection: "row", alignItems: "center", minHeight: 50, paddingHorizontal: 15, paddingVertical: 12, borderRadius: 12, marginTop: 23, gap: 10 },
  permissionsLabel: { flex: 1, fontSize: 16, lineHeight: 22 },
  permissionHelp: { fontSize: 13, lineHeight: 19, marginTop: 10 },
  error: { fontSize: 14, lineHeight: 20, marginTop: 16 },
});
