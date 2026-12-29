import { useEffect, useState } from "react";
import { NativeModules, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import manifest from "../../../package.json";
import { brandCopy } from "../../design/copy";
import { agenticSearchProviderLabel } from "./agentic-search";
import { AgenticSearchSettings } from "./AgenticSearchSettings";
import { BackLayer } from "./BackLayer";
import { IconButton, useDesktop } from "./Ui";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import type { AppColors } from "./theme";
import type { DoompileAppProps } from "./types";

const titles = {
  appearance: "Оформление",
  agents: "Агент",
  safari: brandCopy.agenticSearch,
  transfers: "Перенос данных",
};
export type SettingsSection = keyof typeof titles;

function SettingsVersion({ colors }: { colors: AppColors }) {
  const [version, setVersion] = useState(manifest.version);
  useEffect(() => {
    if (Platform.OS !== "web") {
      // Prefer the installed bundle, including its build number, when available.
      NativeModules.DPInbox?.appBuild?.().then(setVersion).catch(() => {});
    }
  }, []);
  return <Text testID="settings-version" selectable style={[s.version, { color: colors.muted }]}>Версия {version}</Text>;
}

export function SettingsPage({ app, colors, dark, automatic, changeTheme, section, navigate, select, active }: {
  app: DoompileAppProps;
  colors: AppColors;
  dark: boolean;
  automatic: boolean;
  changeTheme: (dark: boolean | null) => void;
  section?: SettingsSection;
  navigate: (next?: SettingsSection) => void;
  select: (id: string) => void;
  active: boolean;
}) {
  const desktop = useDesktop();
  const ios = Platform.OS === "ios";
  const { agents, agenticSearch } = app;
  const waiting = agents?.badge.waiting;
  const back = () => navigate();
  const layout = [s.page, desktop && s.desktopPage];
  const title = [s.title, { color: colors.text }];
  const reminders = app.renderReminders?.({ dark });
  const appearance = automatic ? "Как в системе" : dark ? "Тёмная" : "Светлая";
  const header = section && (
    <View style={[layout, { paddingBottom: 8 }]}>
      <View style={[s.header, s.back]}>
        <IconButton name="arrow-left" label="Назад в настройки" colors={colors} onPress={back}
          testID={section === "safari" ? "agentic-search-back" : "settings-back"} />
        <Text accessibilityRole="header" style={title}>{titles[section]}</Text>
      </View>
    </View>
  );
  const root = (
    <ScrollView testID="settings-page" contentContainerStyle={[layout, s.root]} keyboardShouldPersistTaps="handled">
      <View style={s.header}>
        <Text accessibilityRole="header" style={title}>Настройки</Text>
      </View>
      <SettingsGroup colors={colors} title="Приложение">
        <SettingsRow colors={colors} label={titles.appearance} icon={dark ? "moon" : "sun"}
          testID="settings-appearance" value={appearance} onPress={() => navigate("appearance")} />
        {app.renderPeople?.({ dark, onOpen: select })}
        {agents && <SettingsRow colors={colors} label={titles.agents} value={agents.identity.name} icon="layers" testID="settings-agents"
          detail={waiting ? "Ждут решения · " + waiting : undefined} onPress={() => navigate("agents")} />}
      </SettingsGroup>
      {(ios || app.renderCalendarSettings || reminders || agenticSearch) && (
        <SettingsGroup colors={colors} title="На устройстве">
          {ios && app.renderContactSettings?.({ dark })}
          {app.renderCalendarSettings?.({ dark })}
          {reminders}
          {agenticSearch && (
            <SettingsRow colors={colors} label={titles.safari} icon="globe2"
              value={agenticSearchProviderLabel(agenticSearch.provider)}
              testID="agentic-search-open" valueID="agentic-search-current-provider" onPress={() => navigate("safari")} />
          )}
        </SettingsGroup>
      )}
      <SettingsGroup colors={colors} title="Данные">
        {app.renderSync?.({ dark, onOpen: select })}
        {app.renderLogin?.({ dark })}
        {app.renderTransfers && (
          <SettingsRow colors={colors} label={titles.transfers} icon="file-archive"
            testID="settings-transfers" onPress={() => navigate("transfers")} />
        )}
        {app.renderTrash?.({ dark })}
      </SettingsGroup>
      <SettingsVersion colors={colors} />
    </ScrollView>
  );
  const detail = section && section !== "transfers" && (
    <ScrollView key={section} testID={section === "safari" ? "agentic-search-settings" : "settings-" + section + "-page"}
      contentContainerStyle={[layout, s.body]} keyboardShouldPersistTaps="handled">
      {section === "appearance" && (
        <SettingsGroup colors={colors} title="Тема">
          <SettingsRow colors={colors} label="Как в системе" icon={desktop ? "monitor" : "smartphone"}
            testID="system-theme" checked={automatic} onPress={() => changeTheme(null)} />
          <SettingsRow colors={colors} label="Светлая" icon="sun"
            testID="light-theme" checked={!automatic && !dark} onPress={() => changeTheme(false)} />
          <SettingsRow colors={colors} label="Тёмная" icon="moon"
            testID="dark-theme" checked={!automatic && dark} onPress={() => changeTheme(true)} />
        </SettingsGroup>
      )}
      {section === "agents" && agents && (
        <>
          <SettingsGroup colors={colors}>
            <SettingsRow colors={colors} label="Имя и аватар" value={agents.identity.name} icon="user"
              testID="settings-agent-identity" onPress={() => agents.show("identity")} />
            <SettingsRow colors={colors} label="Провайдеры" value={agents.subscription?.name} icon="monitor"
              detail={agents.subscription ? undefined : "Подключить Codex или Claude Code"}
              testID="settings-agent-providers" onPress={() => agents.show("connect")} />
            <SettingsRow colors={colors} label="Доступ" icon="lock-keyhole" testID="settings-agent-controls"
              detail="Папки, устройства и сервисы" onPress={() => agents.show("access")} />
            <SettingsRow colors={colors} label="Инструкции" icon="list-checks" testID="settings-agent-instructions"
              onPress={() => agents.show("global")} />
            <SettingsRow colors={colors} label="Другие клиенты" icon="globe2" testID="settings-agent-clients"
              detail="Доступ из Codex и Claude Code" onPress={() => agents.show("mcp")} />
          </SettingsGroup>
          <SettingsGroup colors={colors}>
            <SettingsRow colors={colors} label="Чаты" icon="history" testID="settings-agent-threads"
              detail={waiting ? "Ждут решения · " + waiting : undefined} onPress={() => agents.show()} />
            <SettingsRow colors={colors} label="Сообщить о проблеме" icon="circle-alert" testID="settings-complaint"
              onPress={() => agents.show("support")} />
          </SettingsGroup>
        </>
      )}
      {section === "safari" && agenticSearch && <AgenticSearchSettings controls={agenticSearch} colors={colors} />}
    </ScrollView>
  );
  return (
    <>
      <View style={[s.fill, !!section && !ios && s.hidden]} collapsable={false}
        pointerEvents={section ? "none" : "auto"} accessibilityElementsHidden={!!section}>{root}</View>
      {detail && (
        <BackLayer key={section} background={colors.background} onBack={back} disabled={!active}>
          {header}
          {detail}
        </BackLayer>
      )}
      {/* Keep the web import preview and any work in progress when returning to the list. */}
      {app.renderTransfers && (
        <View style={[s.fill, section !== "transfers" && s.hidden]}>
          {section === "transfers" && header}
          <ScrollView contentContainerStyle={[layout, s.body]}>
            {app.renderTransfers({ dark })}
          </ScrollView>
        </View>
      )}
    </>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
  page: {
    width: "100%", maxWidth: 620, alignSelf: "center",
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 36, gap: 22,
  },
  desktopPage: { maxWidth: 736, paddingHorizontal: 28, paddingTop: 28, gap: 24 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  back: { marginLeft: -8 },
  body: { paddingTop: 14 },
  root: { flexGrow: 1 },
  version: { marginTop: "auto", textAlign: "center", fontSize: 13, lineHeight: 18 },
  title: { flexShrink: 1, fontSize: 26, letterSpacing: -.65, fontWeight: "600" },
});
