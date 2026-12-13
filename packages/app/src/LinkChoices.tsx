import { useState } from "react";
import { Linking, Text } from "react-native";
import { Action } from "./Controls";
import type { WebLink } from "../../editor/src/external-links";
import type { AppColors } from "./theme";

/** No previews or outbound requests until the user picks a destination. */
export function LinkChoices({
  links,
  colors,
  testID,
  details = false,
}: {
  links: WebLink[];
  colors: AppColors;
  testID: string;
  details?: boolean;
}) {
  const [limit, setLimit] = useState(6);
  const [failure, setFailure] = useState(false);
  return (
    <>
      {links.slice(0, limit).map((link, index) => (
        <Action
          key={link.href}
          label={"Открыть " + link.hostname}
          detail={details || links.length > 1 ? link.href : undefined}
          colors={colors}
          icon="arrow-up-right"
          testID={testID + (index ? "-" + (index + 1) : "")}
          onPress={() => {
            setFailure(false);
            void Linking.openURL(link.href).catch(() => setFailure(true));
          }}
        />
      ))}
      {links.length > limit && (
        <Action colors={colors} label="Показать ещё ссылки" onPress={() => setLimit((n) => n + 12)} />
      )}
      {failure && (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          Не удалось открыть ссылку.
        </Text>
      )}
    </>
  );
}
