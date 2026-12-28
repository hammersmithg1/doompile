import { Pressable } from "./Ui";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ImageSourcePropType,
} from "react-native";
import brand from "../../design/brand.json";
import { defaultBrandSource, wordmarkSource } from "./branding";
import { appColors, useAppColorScheme } from "./theme";

export interface AuthAction {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

export interface AuthScreenProps {
  actions: AuthAction[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  dark?: boolean;
  body?: ReactNode;
  status?: ReactNode;
  footer?: ReactNode;
  brandImageSource?: ImageSourcePropType;
}

export function AuthScreen(props: AuthScreenProps) {
  const systemDark = useAppColorScheme() === "dark";
  const colors = appColors(props.dark ?? systemDark);
  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      testID="auth-screen"
    >
      <View style={styles.panel}>
        <Image
          source={props.brandImageSource ?? defaultBrandSource()}
          style={styles.icon}
          accessibilityLabel=""
        />
        <Image
          source={wordmarkSource()}
          accessibilityLabel={brand.name}
          resizeMode="contain"
          style={[styles.wordmark, { tintColor: colors.text }]}
        />
        <Text style={[styles.motto, { color: colors.muted }]}>
          {brand.copy.motto}
        </Text>
        <Text style={[styles.heading, { color: colors.text }]}>
          Просто место для заметок.
        </Text>
        <Text style={[styles.hint, { color: colors.muted }]}>
          Войди, чтобы заметки были{"\n"}на всех устройствах.
        </Text>
        {props.body != null && (
          <View style={styles.body}>
            {typeof props.body === "string" ? (
              <Text style={[styles.bodyText, { color: colors.text }]}>
                {props.body}
              </Text>
            ) : (
              props.body
            )}
          </View>
        )}
        {props.actions.length > 0 && (
          <View style={styles.actions}>
            {props.actions.map((action, index) => (
              <Pressable
                key={action.label}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                accessibilityState={{ disabled: Boolean(action.disabled) }}
                disabled={action.disabled}
                onPress={action.onPress}
                testID={`auth-action-${index}`}
                style={({ pressed }) => [
                  styles.action,
                  {
                    backgroundColor: index === 0 ? colors.lime : colors.surface,
                    borderColor: index === 0 ? colors.lime : colors.line,
                    opacity: action.disabled ? 0.45 : pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.actionText,
                    { color: index === 0 ? colors.onLime : colors.text },
                  ]}
                >
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {(props.loading || props.status != null) && (
          <View accessibilityLiveRegion="polite" style={styles.status}>
            {props.loading && (
              <ActivityIndicator size="small" color={colors.accent} />
            )}
            {props.status != null &&
              (typeof props.status === "string" ? (
                <Text style={[styles.statusText, { color: colors.muted }]}>
                  {props.status}
                </Text>
              ) : (
                props.status
              ))}
          </View>
        )}
        {props.error && (
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            style={[
              styles.error,
              { backgroundColor: colors.urgent, borderColor: colors.line },
            ]}
          >
            <Text style={[styles.errorText, { color: colors.text }]}>
              {props.error}
            </Text>
            {props.onRetry && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Повторить"
                onPress={props.onRetry}
                style={styles.retry}
              >
                <Text style={[styles.retryText, { color: colors.danger }]}>
                  Повторить
                </Text>
              </Pressable>
            )}
          </View>
        )}
        {props.footer != null && (
          <View style={styles.footer}>
            {typeof props.footer === "string" ? (
              <Text style={[styles.footerText, { color: colors.muted }]}>
                {props.footer}
              </Text>
            ) : (
              props.footer
            )}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
    paddingVertical: 56,
  },
  panel: { width: "100%", maxWidth: 340, alignItems: "center" },
  icon: { width: 76, height: 76, borderRadius: 18, marginBottom: 23 },
  wordmark: { width: 205, height: 43 },
  motto: { fontSize: 13, lineHeight: 20, marginTop: 4 },
  heading: {
    fontSize: 21,
    lineHeight: 29,
    fontWeight: "600",
    letterSpacing: -0.5,
    marginTop: 44,
    textAlign: "center",
  },
  hint: { fontSize: 15, lineHeight: 23, marginTop: 12, textAlign: "center" },
  body: { width: "100%", alignItems: "center", marginTop: 26 },
  bodyText: {
    fontSize: 16,
    lineHeight: 25,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
  actions: { width: "100%", gap: 10, marginTop: 30 },
  action: {
    minHeight: 49,
    borderWidth: 1,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  actionText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  status: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    marginTop: 23,
    maxWidth: "100%",
  },
  statusText: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
    flexShrink: 1,
  },
  error: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 9,
    marginTop: 24,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 4,
  },
  errorText: { fontSize: 13, lineHeight: 21 },
  retry: {
    alignSelf: "flex-end",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  retryText: { fontSize: 13, fontWeight: "600" },
  footer: { marginTop: 25, width: "100%", alignItems: "center" },
  footerText: { fontSize: 12, lineHeight: 19, textAlign: "center" },
});
