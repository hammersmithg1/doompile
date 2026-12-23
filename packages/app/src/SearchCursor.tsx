import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { View, type ScrollView } from "react-native";

export type SearchCommand = (key: "ArrowUp" | "ArrowDown" | "Enter") => void;
export const SearchCommands = createContext<RefObject<SearchCommand | null> | null>(null);

// The field stays focused while the result list handles navigation. The
// active row is measured because excerpts and task rows have variable height.
export function useSearchCursor(query: string, scope: string, count: number, open: (index: number) => void) {
  const commands = useContext(SearchCommands);
  const [selection, select] = useState<{ query: string; scope: string; index: number }>();
  const index = Math.min(count - 1, selection?.query === query && selection.scope === scope
    ? selection.index : query.trim() ? 0 : -1);
  const scroll = useRef<ScrollView>(null);
  const active = useRef<View>(null);
  const y = useRef(0);

  useLayoutEffect(() => {
    if (!commands) return;
    commands.current = key => {
      if (!count) return;
      if (key === "Enter") open(Math.max(0, index));
      else {
        const next = Math.max(0, Math.min(count - 1, index + (key === "ArrowDown" ? 1 : -1)));
        select({ query, scope, index: next });
      }
    };
    return () => { commands.current = null; };
  }, [commands, count, index, open, query, scope]);

  useLayoutEffect(() => {
    select(undefined);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [query, scope]);
  useLayoutEffect(() => {
    if (!selection || !commands) return;
    const frame = requestAnimationFrame(() => {
      const row = active.current;
      if (!row) return;
      scroll.current?.getNativeScrollRef()?.measureInWindow((_x, top, _w, height) => {
        row.measureInWindow((_rx, ry, _rw, rh) => {
          if (row !== active.current) return;
          const delta = ry < top ? ry - top : Math.max(0, ry + rh - top - height);
          if (delta) scroll.current?.scrollTo({ y: Math.max(0, y.current + delta), animated: false });
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [commands, selection]);
  return {
    scroll, y,
    row: (position: number, element: ReactElement, highlight: string) => !commands ? element : (
      <View key={element.key} collapsable={false} ref={position === index ? active : undefined}
        testID={position === index ? "search-highlight" : undefined}
        style={position === index && { backgroundColor: highlight, borderRadius: 8 }}>
        {element}
      </View>
    ),
  };
}
