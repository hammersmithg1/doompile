import { useWorkspaceView } from "./agent-screen";
import { useMemo, useState } from "react";
import { Keyboard, Text, View } from "react-native";
import { Action, DialogActions, Choice, controls, Field, Sheet } from "./Controls";
import { canReadContacts, type PhoneContact } from "./contacts";
import {
  allowedChoice, bindChoice, ContactResults, ContactSettings, type PersonChoice, useContacts, useDirectory, usePeople,
} from "./ContactViews";
import { isPerson, personAliases, personMatches, uniqueFieldName } from "./person-model";
import { isTaskNote } from "./task-pages";
import { normalize, sourceLabel } from "./library";
import { uuid, type Note } from "./model";
import { noteProperties, propertyNameLimit, propertyTextLimit, type NoteProperty } from "./properties";
import type { AppColors } from "./theme";
import { Pressable, Icon, IconButton } from "./Ui";
import { SettingsRow } from "./SettingsRow";

export { ContactSettingsRow, PeopleProvider } from "./ContactViews";

function NoteRow({ note, query, colors, onPress }: { note: Note; query: string; colors: AppColors; onPress: () => void }) {
  const name = sourceLabel(note);
  const aliases = personAliases(note);
  const detail = isPerson(note) ? aliases.find(value => !!query && normalize(value).includes(normalize(query))) ??
    aliases.find(value => value.length <= 80 && !value.includes("\n")) : "Добавить заметку в люди";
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

/** All three entry points use the same search and identity. In a task or
 * property sheet the chosen person is still a draft until the user saves. */
export function PersonPicker({ title, colors, close, onPick, onClear, initial = "", exclude, browse = false }: {
  title: string; colors: AppColors; close: () => void;
  onPick: (choice: PersonChoice) => boolean;
  onClear?: () => void;
  initial?: string;
  exclude?: string;
  browse?: boolean;
}) {
  const { directory, notes } = usePeople();
  const status = useDirectory();
  const [query, setQuery] = useState(initial);
  const [limit, setLimit] = useState(20);
  const [contact, setContact] = useState<PersonChoice>();
  const [error, setError] = useState("");
  const name = query.trim();
  const matches = useMemo(() => [...notes.values()]
    .filter(n => n.id !== exclude && (isPerson(n) || (!!name && !isTaskNote(n))) && personMatches(n, name))
    .sort((a, b) => Number(isPerson(b)) - Number(isPerson(a)) ||
      Number(normalize(b.title) === normalize(name)) - Number(normalize(a.title) === normalize(name)) ||
      sourceLabel(a).localeCompare(sourceLabel(b), "ru")), [notes, name, exclude]);
  // Only synced person notes can be included. Contact suggestions and
  // typed names, phone numbers and emails stay on this client.
  useWorkspaceView("people", () => ({
    rows: matches.slice(0, Math.min(limit, 120)).map(n => n.id),
  }), browse);
  function pick(value: PersonChoice) {
    if (!allowedChoice(directory, value)) { setError("Доступ к контактам изменился. Выбери контакт заново."); return; }
    Keyboard.dismiss();
    if (!onPick(value)) setError("Не удалось добавить человека. Проверь, доступна ли заметка.");
  }
  const caption = [controls.caption, { color: colors.muted }];
  const select = (note: Note) => pick({
    title: sourceLabel(note), target: { id: note.id }, ...(contact && { contact: contact.contact }),
  });
  const found = matches.slice(0, limit);
  const exact = found.some(item => normalize(sourceLabel(item)) === normalize(name));
  return (
    <Sheet title={contact ? "Связать контакт" : title} colors={colors} close={close}>
      {contact && (
        <View style={{ gap: 5 }}>
          <Text style={{ color: colors.text, fontWeight: "600", fontSize: 17 }}>{contact.title}</Text>
          <Text style={caption}>В новую заметку попадёт только имя. Телефон и почта останутся на iPhone.</Text>
          <Action label="Создать заметку" icon="plus" testID="person-from-contact" colors={colors} onPress={() => pick(contact)} />
          <Text style={caption}>Или выбери существующую заметку</Text>
        </View>
      )}
      <Field draft colors={colors} testID="person-search" placeholder="Имя, почта или телефон"
        value={query} onChangeText={value => { setQuery(value); setError(""); setLimit(20); }}
        autoCorrect={false} autoFocus={!browse && !contact} maxLength={500}
        accessibilityLabel="Найти человека" />
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
      {!contact && !name && onClear && <Action label="Без исполнителя" icon="minus" testID="person-clear" colors={colors} onPress={onClear} />}
      {!name && !contact && !found.length && !canReadContacts(status) && (
        <Text style={{ color: colors.muted, fontSize: 15, lineHeight: 21 }}>
          Введи имя, чтобы выбрать или создать заметку о человеке.
        </Text>
      )}
      {!!found.length && <View>
        {found.map(note => <NoteRow key={note.id} query={name} colors={colors} note={note} onPress={() => select(note)} />)}
        {matches.length > limit && <Action colors={colors} label="Показать ещё" onPress={() => setLimit(n => n + 30)} />}
      </View>}
      {!!name && !contact && (
        <Action colors={colors} icon="plus" label={(exact ? "Создать ещё одну заметку «" : "Создать «") + name + "»"} testID="person-create"
          onPress={() => pick({ title: name, target: { id: uuid(), create: name } })} />
      )}
      {contact
        ? <Action colors={colors} label="Назад к контактам" icon="arrow-left" onPress={() => { setContact(undefined); setQuery(""); setError(""); }} />
        : <ContactResults colors={colors} query={query} exclude={exclude} omit={found.map(n => n.id)}
            choose={choice => {
              if (!choice.contact) return pick(choice);
              Keyboard.dismiss();
              setContact(choice);
              setQuery(choice.title);
            }} />}
      {browse && !contact && !name && !canReadContacts(status) && <ContactSettings colors={colors} />}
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
  const { repository, directory } = usePeople();
  return <PersonPicker {...options} onPick={choice => {
    if (!repository.savePerson(choice.target)) return false;
    bindChoice(directory, choice);
    options.close();
    onSelect(choice.target.id, choice.title);
    return true;
  }} />;
}

export function PersonSheet({ note, colors, close, edit }: {
  note: Note; colors: AppColors; close: () => void; edit: (field: NoteProperty) => void;
}) {
  const { repository, directory, notes } = usePeople();
  const [mode, setMode] = useState<"card" | "alias" | "link" | "remove">("card");
  const [query, setQuery] = useState("");
  const [move, setMove] = useState<PersonChoice>();
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const status = useDirectory();
  const linked = [...status.links].filter(([, id]) => id === note.id).map(([id]) => id);
  const { rows, ready, revision, error: contactError } = useContacts("", linked);
  const warning = error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>;
  const caption = { color: colors.muted, fontSize: 14, lineHeight: 20 };
  const title = sourceLabel(note);
  const saved = new Set([title, ...personAliases(note)].map(normalize));
  const duplicate = saved.has(normalize(value));
  const reset = () => {
    Keyboard.dismiss();
    setError(""); setQuery(""); setLabel(""); setValue(""); setMove(undefined); setMode("card");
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
  if (mode === "link" && move?.contact) {
    const previous = notes.get(move.contact.previous ?? "");
    return (
      <Sheet title="Перенести контакт?" colors={colors} close={reset}>
        <Text style={caption}>
          Контакт «{move.title}» будет связан с «{title}» на этом iPhone.
          Заметка «{previous ? sourceLabel(previous) : "Без названия"}» и все её данные останутся.
        </Text>
        {warning}
        <Action colors={colors} label="Перенести контакт" testID="person-confirm-transfer" primary onPress={() => {
          if (!allowedChoice(directory, move)) return setError("Доступ к контактам изменился. Выбери контакт заново.");
          bindChoice(directory, move);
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
          setMove({ title: c.name, target: { id: note.id }, contact: { id: c.id, revision: status.revision, previous } });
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
    <Sheet title="Добавить контактные данные" colors={colors} close={reset} footer={
      <DialogActions colors={colors} cancel={reset} mobileCancel={false}>
        <Action colors={colors} primary testID="person-save-alias" label="Добавить в заметку"
          disabled={!value.trim() || duplicate} onPress={() => add(label.trim() || "Другое имя", value)} />
      </DialogActions>
    }>
      <Text style={caption}>По этим данным можно найти «{title}» на всех устройствах.</Text>
      <Field draft value={label} onChangeText={setLabel} colors={colors} testID="person-alias-label" autoFocus maxLength={propertyNameLimit}
        placeholder="Другое имя, почта, мессенджер" accessibilityLabel="Название свойства" />
      <Field draft colors={colors} value={value} onChangeText={setValue} testID="person-alias-value"
        placeholder="Значение" accessibilityLabel="Значение свойства" autoCapitalize="none" autoCorrect={false} maxLength={propertyTextLimit} />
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
    <Sheet title={title} colors={colors} close={close}>
      <Text style={caption}>Имя и текстовые свойства заметки доступны в поиске людей.</Text>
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
      <Action colors={colors} icon="plus" label="Добавить почту, мессенджер или имя" testID="person-add-alias" onPress={() => setMode("alias")} />
      {canReadContacts(status) ? <>
        <Action colors={colors} icon="smartphone" label="Связать контакт iPhone" testID="person-bind" onPress={() => setMode("link")} />
        {rows.map(row)}
        {ready && !contactError && rows.length < linked.length && <Text style={caption}>Некоторые контакты сейчас недоступны на этом iPhone.</Text>}
        {contactError && <Choice colors={colors} label="Повторить поиск контактов" onPress={() => void directory.refresh()} />}
      </> : <ContactSettings colors={colors} />}
      {warning}
      <Action colors={colors} icon="minus" label="Убрать из людей" onPress={() => setMode("remove")} testID="person-remove" />
    </Sheet>
  );
}
