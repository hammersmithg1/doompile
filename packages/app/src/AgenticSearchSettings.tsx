import { ActivityIndicator, Text, View } from "react-native";
import { agenticSearchProviders, type AgenticSearchControls } from "./agentic-search";
import { SettingsGroup, SettingsRow } from "./SettingsRow";
import type { AppColors } from "./theme";
import { Icon } from "./Ui";

export function AgenticSearchSettings({ controls, colors }: {
  controls: AgenticSearchControls;
  colors: AppColors;
}) {
  const disabled = controls.loading || controls.busy;
  const help = { color: colors.muted, fontSize: 14, lineHeight: 20 };
  return (
    <>
      <View style={{ gap: 8 }}>
        {controls.settingsLinkSupported !== false ? (
          <>
            <SettingsGroup colors={colors}>
              <SettingsRow colors={colors} label="Разрешить в Safari" icon="settings"
                testID="agentic-search-permissions" onPress={controls.onOpenSettings}
                action={<Icon name="arrow-up-right" color={colors.muted} size={18} />} />
            </SettingsGroup>
            <Text style={help}>
              {controls.extensionEnabled === true ? "Разреши доступ ко всем сайтам." : "Включи расширение и разреши доступ ко всем сайтам."}
            </Text>
          </>
        ) : !controls.loading && (
          <Text style={help}>Открой настройки Safari → Расширения → Agentic Search и разреши доступ ко всем сайтам.</Text>
        )}
        {controls.error && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[help, { color: colors.danger }]}>
            {controls.error}
          </Text>
        )}
      </View>
      <SettingsGroup colors={colors} title="Поиск из адресной строки Safari">
        {agenticSearchProviders.map(provider => (
          <SettingsRow key={provider.id} colors={colors} label={provider.label}
            detail={provider.id === "system" ? "Без перенаправления" : undefined}
            testID={`agentic-search-provider-${provider.id}`}
            checked={controls.provider === provider.id} disabled={disabled}
            action={disabled && controls.provider === provider.id ? <ActivityIndicator size="small" color={colors.muted} /> : undefined}
            onPress={() => controls.onChange(provider.id)} />
        ))}
      </SettingsGroup>
    </>
  );
}
