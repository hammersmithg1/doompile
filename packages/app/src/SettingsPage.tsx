import { useState } from "react";
import { Image, Platform, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { brandCopy } from "../../design/copy";
import tokens from "../../design/tokens.json";
import { agenticSearchProviderLabel } from "./agentic-search";
import { defaultBrandSource } from "./branding";
import { useDesktop } from "./Ui";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import type { AppColors } from "./theme";
import type { DoompileAppProps } from "./types";

export function SettingsPage({ app, colors, dark, automatic, changeTheme, openSearchSettings, select }: {
  app: DoompileAppProps;
  colors: AppColors;
  dark: boolean;
  automatic: boolean;
  changeTheme: (dark: boolean | null) => void;
  openSearchSettings: () => void;
  select: (id: string) => void;
}) {
  const desktop = useDesktop();
  const [transfer, setTransfer] = useState(false);
  const track = { false: colors.line, true: colors.accent };
  const thumb = tokens.settings.glyph;
  const toggle = (id: string, label: string, value: boolean, update: (next: boolean) => void) => (
    <Switch testID={id} accessibilityLabel={label} value={value}
      onValueChange={update} trackColor={track} thumbColor={thumb}
      {...(Platform.OS === "web" ? { activeThumbColor: thumb, style: { height: 24, width: 48 } } : {})} />
  );
  return (
    <ScrollView testID="settings-page" contentContainerStyle={[s.page, desktop && s.desktopPage]} keyboardShouldPersistTaps="handled">
      {desktop ? (
        <View style={s.desktopTitle}>
          <Text accessibilityRole="header" style={[s.title, { color: colors.text }]}>Настройки</Text>
          <View style={{ flex: 1 }} />
          <Image accessible={false} source={app.brandImageSource ?? defaultBrandSource()} style={s.smallMark} />
          <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>Doompile</Text>
        </View>
      ) : (
        <View style={s.identity}>
          <Image accessible={false} source={app.brandImageSource ?? defaultBrandSource()} style={s.mark} />
          <Text accessibilityRole="header" style={[s.title, { color: colors.text }]}>Doompile</Text>
          <Text style={{ color: colors.muted, fontSize: 16 }}>{brandCopy.motto}</Text>
        </View>
      )}
      <SettingsGroup colors={colors} title={app.renderCalendarSettings || app.renderReminders ? "Люди и встречи" : "Люди"}>
        {app.renderPeople?.({ dark, onOpen: select })}
        {Platform.OS === "ios" && app.renderContactSettings?.({ dark })}
        {app.renderCalendarSettings?.({ dark })}
        {app.renderReminders?.({ dark })}
      </SettingsGroup>
      {app.agents && (
        <SettingsGroup colors={colors} title={app.agents.identity.name}>
          <SettingsRow colors={colors} label="Диалоги" tile="search" icon="users" testID="settings-agent-threads"
            value={app.agents.badge.waiting ? "Ждут решения · " + app.agents.badge.waiting : undefined}
            onPress={() => app.agents?.show()} />
          <SettingsRow colors={colors} label="Настройки агента" tile="system" icon="settings2" testID="settings-agents"
            detail="Провайдеры, доступ и инструкции" onPress={() => app.agents?.show("settings")} />
          <SettingsRow colors={colors} label="Сообщить о проблеме" tile="transfer" icon="circle-alert" testID="settings-complaint"
            onPress={() => app.agents?.show("support")} />
        </SettingsGroup>
      )}
      <SettingsGroup colors={colors} title="Интерфейс">
        <SettingsRow colors={colors} label="Тёмная тема" tile="theme" icon="moon"
          action={toggle("theme-toggle", "Тёмная тема", dark, changeTheme)} />
        <SettingsRow colors={colors} label="Как в системе" tile="system"
          icon={Platform.OS === "ios" ? "smartphone" : "monitor"}
          action={toggle("system-theme", "Как в системе", automatic, on => changeTheme(on ? null : dark))} />
        {app.agenticSearch && (
          <SettingsRow colors={colors} label={brandCopy.agenticSearch} tile="search" icon="globe2"
            value={agenticSearchProviderLabel(app.agenticSearch.provider)}
            testID="agentic-search-open" valueID="agentic-search-current-provider" onPress={openSearchSettings} />
        )}
      </SettingsGroup>
      <SettingsGroup colors={colors} title="Хранение и синхронизация">
        {app.renderLogin?.({ dark })}
        {app.renderSync?.({ dark, onOpen: select })}
        {app.renderTrash?.({ dark })}
        {app.renderTransfers && (
          <>
            <SettingsRow colors={colors} label="Перенос данных" tile="transfer" icon="file-archive"
              testID="settings-transfers" expanded={transfer} onPress={() => setTransfer(value => !value)} />
            <View style={[s.details, !transfer && { display: "none" }]}>{app.renderTransfers({ dark })}</View>
          </>
        )}
      </SettingsGroup>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: {
    width: "100%", maxWidth: 620, alignSelf: "center",
    paddingHorizontal: 16, paddingTop: 16, paddingBottom: 36, gap: 24,
  },
  desktopPage: { maxWidth: 790, paddingHorizontal: 28, paddingTop: 24, gap: 20 },
  desktopTitle: { flexDirection: "row", alignItems: "center", gap: 9, paddingBottom: 8 },
  smallMark: { width: 30, height: 30, borderRadius: 15 },
  identity: { alignItems: "center", gap: 4, paddingBottom: 5 },
  mark: { width: 90, height: 90, borderRadius: 45, marginBottom: 7 },
  title: { fontSize: 26, letterSpacing: -.65, fontWeight: "600" },
  details: { paddingHorizontal: 16, paddingBottom: 18 },
});
