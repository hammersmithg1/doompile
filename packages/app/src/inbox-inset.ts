import { createContext } from "react";

/** Only the visible Inbox composer may extend into the lower safe area.
 * The native host owns keyboard avoidance and every other page uses its
 * normal system insets. */
export const InboxInset = createContext<((visible: boolean) => void) | null>(null);
