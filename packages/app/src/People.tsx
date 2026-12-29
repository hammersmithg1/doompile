import { useMemo, useState } from "react";
import { Keyboard, Text, View } from "react-native";
import { Action, DialogActions, Choice, controls, Field, Sheet } from "./Controls";
import { canReadContacts, type PhoneContact } from "./contacts";
import {
  ContactResults, ContactSettings, DirectoryAccess, type PersonChoice, useContactHits, useContacts, useDirectory, usePeople,
} from "./ContactViews";
import { comparePeople, isPerson, personAliases, personMatches, uniqueFieldName } from "./person-model";
import { isTaskNote } from "./task-pages";
import { normalize, sourceLabel } from "./library";
import { uuid, type Note } from "./model";
import { noteProperties, propertyNameLimit, propertyTextLimit, type NoteProperty } from "./properties";
import type { AppColors } from "./theme";
import { Pressable, Icon, IconButton } from "./Ui";
import { SettingsRow } from "./SettingsRow";

export { ContactSettingsRow, PeopleProvider } from "./ContactViews";

function NoteRow({ note, query, hint, colors, onPress }: {
  note: Note; query: string; hint?: string; colors: AppColors; onPress: () => void;
}) {
  const name = sourceLabel(note);
  const aliases = personAliases(note);
  const detail = isPerson(note) ? aliases.find(value => !!query && normalize(value).includes(normalize(query))) ??
    hint ?? aliases.find(value => value.length <= 80 && !value.includes("\n")) ?? note.preview : "Добавить заметку в люди";
  return (
    <Pressable testID={"person-select-" + note.id} accessibilityRole="button"
      accessibilityLabel={[name, detail].filter(Boolean).join(", ")} onPress={onPress}
      style={({ pressed }) => [controls.row, { minHeight: 48, paddingVertical: 6, opacity: pressed ? 0.6 : 1 }]}>
      <Icon name={isPerson(note) ? "user" : "file-text"} color={colors.muted} size={19} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.text, fontSize: 16 }}>{name}</Text>
        {!!detail && <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>{detail}</Text>}
      </View>
    </Pressable>
  );
}

/** Search people, mention and assign using one list. A new task's assignee
 * is still a draft until the user saves. A merge can only select a person. */
export function PersonPicker({ title, colors, close, onPick, onClear, initial = "", exclude, browse = false, merge }: {
  title: string; colors: AppColors; close: () => void;
  onPick: (choice: PersonChoice) => boolean;
  onClear?: () => void;
  initial?: string;
  exclude?: string;
  browse?: boolean;
  merge?: Note;
}) {
  const { notes } = usePeople();
  const status = useDirectory();
  const [query, setQuery] = useState(initial);
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState("");
  const name = query.trim();
  const hits = useContactHits(name || merge?.title || "");
  const matches = useMemo(() => {
    const exact = normalize(name || merge?.title || "");
    return [...notes.values()]
      .filter(n => n.id !== exclude && (isPerson(n) ? personMatches(n, name) || hits.has(n.id)
        : !merge && !!name && !isTaskNote(n) && personMatches(n, name)))
      .sort((a, b) => Number(isPerson(b)) - Number(isPerson(a)) ||
        Number(normalize(b.title) === exact) - Number(normalize(a.title) === exact) ||
        comparePeople(a, b));
  }, [notes, name, exclude, hits, merge]);
  function pick(value: PersonChoice) {
    Keyboard.dismiss();
    if (!onPick(value)) setError("Не удалось выбрать человека. Проверь, доступна ли заметка.");
  }
  const found = matches.slice(0, limit);
  const key = normalize(name);
  const exact = !!name && matches.some(item => normalize(sourceLabel(item)) === key ||
    personAliases(item).some(alias => normalize(alias) === key));
  return (
    <Sheet title={title} colors={colors} close={close}>
      {merge && <Text style={{ color: colors.muted, fontSize: 15, lineHeight: 21 }}>
        Выбери вторую заметку о человеке «{sourceLabel(merge)}».
      </Text>}
      <Field draft colors={colors} testID="person-search" placeholder="Имя, почта или телефон"
        value={query} onChangeText={value => { setQuery(value); setError(""); setLimit(20); }}
        autoCorrect={false} autoFocus={!browse && !merge} maxLength={500}
        accessibilityLabel="Найти человека" />
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
      {browse && !name && <DirectoryAccess colors={colors} />}
      {browse && !name && canReadContacts(status) && <Text testID={status.busy ? "contacts-progress" : "contacts-index-ready"}
        style={[controls.caption, { color: colors.muted }]}>
        {status.busy ? "Обновляем контакты…" : "Люди · " + matches.length}
      </Text>}
      {!name && onClear && <Action label="Без исполнителя" icon="minus" testID="person-clear" colors={colors} onPress={onClear} />}
      {!found.length && !status.busy && (merge || !name) && (
        <Text style={{ color: colors.muted, fontSize: 15, lineHeight: 21 }}>
          {merge ? name ? "Никого не нашли. Попробуй другое имя." : "Других людей пока нет."
            : "Введи имя, чтобы выбрать или создать заметку о человеке."}
        </Text>
      )}
      {!!found.length && <View>
        {found.map(note => <NoteRow key={note.id} query={name} colors={colors} note={note} hint={hits.get(note.id)?.hint}
          onPress={() => pick({ title: sourceLabel(note), target: { id: note.id } })} />)}
        {matches.length > limit && <Action colors={colors} label="Показать ещё" onPress={() => setLimit(n => n + 30)} />}
      </View>}
      {!!name && !merge && (
        <Action colors={colors} icon="plus" label={(exact ? "Создать ещё одну заметку «" : "Создать «") + name + "»"} testID="person-create"
          onPress={() => pick({ title: name, target: { id: uuid(), create: name } })} />
      )}
    </Sheet>
  );
}

export function PeopleButton({ colors, onOpen }: { colors: AppColors; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <SettingsRow colors={colors} icon="users" label="Люди"
      testID="people-button" onPress={() => setOpen(true)} />
    {open && <PickAndSave title="Люди" colors={colors} close={() => setOpen(false)} browse onSelect={onOpen} />}
  </>;
}

export function PickAndSave({ onSelect, ...options }: Omit<Parameters<typeof PersonPicker>[0], "onPick"> & {
  onSelect: (id: string, title: string) => void;
}) {
  const { repository } = usePeople();
  return <PersonPicker {...options} onPick={choice => {
    if (!repository.savePerson(choice.target)) return false;
    options.close();
    onSelect(choice.target.id, choice.title);
    return true;
  }} />;
}

export function PersonSheet({ note, colors, close, edit, copy, origin, recordingNoteId }: {
  note: Note; colors: AppColors; close: () => void; edit: (field: NoteProperty) => void;
  copy: (id: string) => void; origin?: string; recordingNoteId?: string;
}) {
  const { repository, directory, notes } = usePeople();
  const [mode, setMode] = useState<"card" | "alias" | "link" | "remove" | "merge">("card");
  const [query, setQuery] = useState("");
  const [move, setMove] = useState<{ id: string; title: string; previous: string; revision: number }>();
  const [pair, setPair] = useState<{ primary: Note; other: Note }>();
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const status = useDirectory();
  const linked = [...status.links].filter(([, id]) => id === note.id || id === pair?.other.id).map(([id]) => id);
  const { rows, ready, revision, error: contactError } = useContacts("", linked);
  const warning = error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>;
  const caption = { color: colors.muted, fontSize: 14, lineHeight: 20 };
  const title = sourceLabel(note);
  const saved = new Set([title, ...personAliases(note)].map(normalize));
  const duplicate = saved.has(normalize(value));
  const reset = () => {
    Keyboard.dismiss();
    setError(""); setQuery(""); setLabel(""); setValue(""); setMove(undefined); setPair(undefined); setMode("card");
  };
  if (!isPerson(note)) return (
    <Sheet title="Добавить в люди" colors={colors} close={close}>
      <Text style={caption}>Заметку «{title}» можно будет найти в списке людей, указать в задаче и упомянуть через @.</Text>
      {warning}
      <DialogActions colors={colors} cancel={close} mobileCancel={false}>
        <Action primary label="Добавить в люди" colors={colors} testID="person-mark"
          onPress={() => { if (!repository.savePerson({ id: note.id })) setError("Не удалось сохранить заметку."); }} />
      </DialogActions>
    </Sheet>
  );
  if (mode === "remove") return (
    <Sheet title="Убрать из людей?" colors={colors} close={reset}>
      <Text style={caption}>Заметка «{title}», её свойства и поручения останутся. Связи с контактами на этом устройстве будут удалены.</Text>
      {warning}
      <DialogActions colors={colors} cancel={reset}>
        <Action colors={colors} danger icon="minus" label="Убрать из людей" testID="person-confirm-remove" onPress={() => {
          if (!repository.unmarkPerson(note.id)) return setError("Не удалось сохранить заметку.");
          directory.unlink(note.id);
          close();
        }} />
      </DialogActions>
    </Sheet>
  );
  if (mode === "merge" && !pair) return (
    <PersonPicker title="Объединить с дублем" colors={colors} exclude={note.id} merge={note} close={reset}
      onPick={choice => {
        const other = notes.get(choice.target.id);
        if (!isPerson(other)) return false;
        setPair({ primary: note, other });
        return true;
      }} />
  );
  if (mode === "merge" && pair) {
    const recording = recordingNoteId === pair.other.id;
    const details = [pair.primary, pair.other].map(item => ({
      item,
      detail: [
        ...rows.filter(contact => status.links.get(contact.id) === item.id).map(contact => contact.hint),
        ...personAliases(item), item.preview,
      ].filter(Boolean).join(" · "),
    }));
    return (
      <Sheet title="Объединить заметки?" colors={colors} close={reset} footer={
        <DialogActions cancel={reset} colors={colors}>
          <Action primary label="Объединить" colors={colors} testID="person-confirm-merge" disabled={recording} onPress={() => {
            if (recording) return;
            if (!repository.mergePeople(pair.primary, pair.other, origin))
              return setError("Не удалось объединить заметки. Проверь изменения, связи и размер заметок.");
            directory.reconcile();
            reset();
          }} />
        </DialogActions>
      }>
        {details.map(({ item, detail }, index) => (
          <View key={item.id} style={[controls.row, { paddingVertical: 6, gap: 12 }]}>
            <Icon name="user" color={index ? colors.muted : colors.accent} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={caption}>{index ? "Дубль" : "Основная заметка"}</Text>
              <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600" }}>{sourceLabel(item)}</Text>
              {!!detail && <Text style={caption} numberOfLines={2}>{detail}</Text>}
            </View>
          </View>
        ))}
        <Text style={caption}>Текст, имена, свойства и связи перейдут в основную заметку. Старые личные ссылки откроют её. Разделить заметки обратно одной кнопкой нельзя.</Text>
        {recording && <Text accessibilityRole="alert" style={caption}>Сначала заверши запись в заметке-дубле.</Text>}
        {warning}
      </Sheet>
    );
  }
  if (mode === "link" && move) {
    const previous = notes.get(move.previous);
    return (
      <Sheet title="Перенести контакт?" colors={colors} close={reset}>
        <Text style={caption}>
          Контакт «{move.title}» будет связан с «{title}» на этом iPhone.
          Заметка «{previous ? sourceLabel(previous) : "Без названия"}» и все её данные останутся.
        </Text>
        {warning}
        <Action colors={colors} label="Перенести контакт" testID="person-confirm-transfer" primary onPress={() => {
          if (directory.snapshot().revision !== move.revision || !directory.bind(move.id, note.id, move.previous))
            return setError("Доступ к контактам изменился. Выбери контакт заново.");
          reset();
        }} />
        <Action colors={colors} label="Отмена" onPress={reset} />
      </Sheet>
    );
  }
  if (mode === "link") return (
    <Sheet title="Связать контакт" colors={colors} close={reset}>
      <Text style={caption}>Контакт будет связан с «{title}» на этом iPhone. Можно связать несколько контактов.</Text>
      <Field draft value={query} onChangeText={setQuery} colors={colors} testID="person-contact-search"
        placeholder="Имя, почта или телефон" accessibilityLabel="Поиск контакта" autoCorrect={false} autoFocus />
      {!canReadContacts(status) && <ContactSettings colors={colors} />}
      <ContactResults colors={colors} query={query} exclude={note.id} bind={c => {
        const previous = status.links.get(c.id);
        if (previous && isPerson(notes.get(previous))) {
          Keyboard.dismiss();
          setMove({ title: c.name, id: c.id, revision: status.revision, previous });
        } else if (directory.bind(c.id, note.id, previous)) reset();
      }} />
    </Sheet>
  );
  function add(name: string, text: string) {
    const current = repository.getSnapshot().notes.find(n => n.id === note.id);
    if (!isPerson(current) || !text.trim() || saved.has(normalize(text))) return;
    if (text.trim().length > propertyTextLimit || !repository.changeProperty(note.id, null, {
      id: uuid(), kind: "text", name: uniqueFieldName(current, name), value: text.trim(),
    })) return setError("Не удалось добавить свойство. Проверь название и значение.");
    reset();
  }
  if (mode === "alias") return (
    <Sheet title="Добавить псевдоним" colors={colors} close={reset} footer={
      <DialogActions colors={colors} cancel={reset} mobileCancel={false}>
        <Action colors={colors} primary testID="person-save-alias" label="Добавить в заметку"
          disabled={!value.trim() || duplicate} onPress={() => add(label.trim() || "Другое имя", value)} />
      </DialogActions>
    }>
      <Text style={caption}>Псевдоним работает в поиске, упоминаниях через @ и при выборе исполнителя.</Text>
      <Field draft colors={colors} value={value} onChangeText={setValue} testID="person-alias-value" autoFocus
        placeholder="Другое имя, ник или почта" accessibilityLabel="Псевдоним" autoCapitalize="none" autoCorrect={false}
        maxLength={propertyTextLimit} onSubmitEditing={() => add(label.trim() || "Другое имя", value)} />
      <Field draft value={label} onChangeText={setLabel} colors={colors} testID="person-alias-label" maxLength={propertyNameLimit}
        placeholder="Название поля (необязательно)" accessibilityLabel="Название свойства" />
      {duplicate && <Text style={caption}>Эти данные уже есть в заметке.</Text>}
      {warning}
    </Sheet>
  );
  function row(contact: PhoneContact, contactIndex: number) {
    const aliases = [
      { name: "Другое имя", value: contact.name },
      ...(contact.emails ?? []).map(value => ({ name: "Почта", value })),
      ...(contact.phones ?? []).map(value => ({ name: "Телефон", value })),
    ];
    return (
      <View key={contact.id} style={{ borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 6 }}>
        <View style={controls.row}>
          <Text style={{ color: colors.text, fontSize: 16, flex: 1 }}>{contact.name}</Text>
          <IconButton colors={colors} name="x" label={"Отвязать " + contact.name}
            onPress={() => directory.unlink(note.id, contact.id)} />
        </View>
        {aliases.filter(alias => !saved.has(normalize(alias.value))).map((alias, index) => (
          <Action key={index} icon="plus" testID={"person-copy-contact-" + contactIndex + "-" + index} label={alias.value} detail="Сохранить в заметке"
            colors={colors} onPress={() => { if (revision === directory.snapshot().revision) add(alias.name, alias.value); }} />
        ))}
      </View>
    );
  }
  return (
    <Sheet title={title} titleLines={2} colors={colors} close={close}>
      <Action colors={colors} icon="plus" label="Добавить псевдоним" testID="person-add-alias" onPress={() => setMode("alias")} />
      <Action colors={colors} icon="link2" label="Скопировать личную ссылку" testID="person-copy-link" onPress={() => { close(); copy(note.id); }} />
      <Action colors={colors} icon="users" label="Объединить с дублем" testID="person-merge" onPress={() => setMode("merge")} />
      {noteProperties(note).map(field => field.kind === "text" && field.value ? (
        <Pressable key={field.id} accessibilityRole="button" accessibilityLabel={"Изменить свойство " + field.name}
          testID={"person-edit-" + field.id} onPress={() => edit(field)}
          style={({ pressed }) => [controls.row, { minHeight: 44, opacity: pressed ? 0.6 : 1 }]}>
          <View style={{ flex: 1 }}>
            <Text style={caption} numberOfLines={1}>{field.name}</Text>
            <Text style={{ color: colors.text, fontSize: 16 }} numberOfLines={1}>{field.value}</Text>
          </View>
          <Icon name="chevron-right" color={colors.muted} size={16} />
        </Pressable>
      ) : null)}
      {canReadContacts(status) ? <>
        <Action colors={colors} icon="smartphone" label="Связать контакт iPhone" testID="person-bind" onPress={() => setMode("link")} />
        {rows.map(row)}
        {ready && !contactError && rows.length < linked.length && <Text style={caption}>Некоторые контакты сейчас недоступны на этом iPhone.</Text>}
        {contactError && <Choice colors={colors} label="Повторить поиск контактов" onPress={() => void directory.refresh()} />}
      </> : status.enabled && <ContactSettings colors={colors} />}
      {warning}
      <Action colors={colors} icon="minus" label="Убрать из людей" onPress={() => setMode("remove")} testID="person-remove" />
    </Sheet>
  );
}
