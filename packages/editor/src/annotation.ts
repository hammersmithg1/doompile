import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** Local decoration only. Never serialized in a document, history or export. */
const key = new PluginKey<DecorationSet>("doompile-annotation");
export const annotation = Extension.create({
  name: "annotation",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, previous) {
            const value = transaction.getMeta(key);
            if (value === undefined) return previous.map(transaction.mapping, transaction.doc);
            if (!value) return DecorationSet.empty;
            const { from, to, text } = value;
            if (
              !Number.isInteger(from) ||
              !Number.isInteger(to) ||
              from < 0 ||
              from >= to ||
              to > transaction.doc.content.size ||
              transaction.doc.textBetween(from, to, "\n", "\n") !== text
            )
              return DecorationSet.empty;
            return DecorationSet.create(transaction.doc, [
              Decoration.inline(
                from,
                to,
                { class: "agent-annotation" },
                { inclusiveStart: false, inclusiveEnd: false },
              ),
            ]);
          },
        },
        props: { decorations: (state) => key.getState(state) },
        view(view) {
          let last = "";
          const update = () => {
            const anchor = window.__DOOMPILE_MEDIA_STATE__?.annotation;
            const next = anchor ? JSON.stringify(anchor) : "";
            if (last === next) return;
            last = next;
            view.dispatch(view.state.tr.setMeta(key, anchor ?? null).setMeta("addToHistory", false));
          };
          window.addEventListener("doompile-media-state", update);
          return { destroy: () => window.removeEventListener("doompile-media-state", update) };
        },
      }),
    ];
  },
});
