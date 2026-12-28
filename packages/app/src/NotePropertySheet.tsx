import { useMemo, useState } from "react";
import { Keyboard, Text, View } from "react-native";
import { Action, DialogActions, Choice, controls, DateChoice, Field, Sheet } from "./Controls";
import { dailyNoteDate, noteParentId } from "./daily";
import { normalize, sourceLabel } from "./library";
import { uuid, type Note } from "./model";
import {
  noteProperties, propertyKinds, propertyLimit, propertyNameKey, propertyNameLimit, propertyTextLimit,
  type NoteProperty, type PropertyKind,
} from "./properties";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { Pressable, Icon, IconButton } from "./Ui";
import { Segment } from "./TaskProperties";
import { allowedChoice, bindChoice, ContactResults, type PersonChoice, usePeople } from "./ContactViews";
import { isPerson, personMatches } from "./person-model";

type Reference = { id: string; person?: PersonChoice } | { create: string };

export function NotePropertySheet({
  note, notes, field, colors, close, repository,
}: {
  note: Note;
  notes: ReadonlyMap<string, Note>;
  field?: NoteProperty;
  colors: AppColors;
  close: () => void;
  repository: NotesRepository;
}) {
  const [name, setName] = useState(field?.name ?? "");
  const { directory } = usePeople();
  const [kind, setKind] = useState<PropertyKind>(field?.kind ?? "text");
  const [text, setText] = useState(field?.kind === "text" || field?.kind === "number" ? String(field.value ?? "") : "");
  const [date, setDate] = useState(field?.kind === "date" ? field.value : null);
  const [checked, setChecked] = useState(field?.kind === "checkbox" && field.value);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<Reference | null>(field?.kind === "note" && field.value ? { id: field.value } : null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const properties = noteProperties(note);
  const match = propertyNameKey(name);
  const duplicate = properties.some((p) => p.id !== field?.id && propertyNameKey(p.name) === match);
  const full = !field && properties.length >= propertyLimit;
  const caption = [controls.caption, { color: colors.muted }];
  const suggestions = useMemo(() => {
    if (field) return [];
    const known = new Map<string, Pick<NoteProperty, "name" | "kind">>();
    for (const source of notes.values()) {
      if (source.id === note.id) continue;
      for (const item of noteProperties(source)) {
        const key = propertyNameKey(item.name);
        if (!known.has(key) && item.name.length <= 24 && !properties.some((p) => propertyNameKey(p.name) === key)) {
          known.set(key, item);
          if (known.size === 3) return [...known.values()];
        }
      }
    }
    return [...known.values()];
  }, [notes, note, field]);
  const matches = useMemo(() => {
    if (kind !== "note" || target) return [];
    const value = normalize(query);
    return [...notes.values()].filter((item) => item.id !== note.id && !dailyNoteDate(item) &&
      (normalize(sourceLabel(item)).includes(value) || (isPerson(item) && personMatches(item, value)))).sort((a, b) =>
        Number(normalize(sourceLabel(b)) === value) - Number(normalize(sourceLabel(a)) === value),
      ).slice(0, 6);
  }, [note.id, notes, query, kind, target]);
  const title = query.trim();
  const number = text.trim().replace(",", ".");
  const invalidNumber = kind === "number" && !!number &&
    (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number) || !Number.isFinite(Number(number)));
  const pendingSearch = kind === "note" && !target && !!title;
  const person = kind === "note" && target && "id" in target ? target.person : undefined;
  const invalid = full ? "В этой заметке уже " + propertyLimit + " свойств." :
    duplicate ? "Свойство с таким названием уже есть." :
    invalidNumber ? "Введи число, например 12,5." : "";
  const save = () => {
    if (!match || invalid || pendingSearch) return;
    const base = { name: name.trim(), id: field?.id ?? uuid() };
    let next: NoteProperty;
    switch (kind) {
      case "text": next = { ...base, kind, value: text.trim() || null }; break;
      case "number": next = { ...base, kind, value: number ? Number(number) : null }; break;
      case "date": next = { ...base, kind, value: date }; break;
      case "checkbox": next = { ...base, kind, value: checked }; break;
      case "note": next = { ...base, kind, value: target && "id" in target ? target.id : null }; break;
    }
    if (!allowedChoice(directory, person)) return setError("Доступ к контактам изменился. Выбери контакт заново.");
    if (repository.changeProperty(note.id, field ?? null, next, kind === "note" && target && "create" in target ? target.create : person?.target)) {
      bindChoice(directory, person);
      close();
    } else setError("Не удалось сохранить свойство. Проверь, не изменилась ли заметка.");
  };
  if (confirm && field) return (
    <Sheet title="Удалить свойство?" colors={colors} close={() => setConfirm(false)}>
      <Text style={{ color: colors.text, fontSize: 16, lineHeight: 23 }}>
        Удалить «{field.name}» из этой заметки?{field.kind === "note" ? " Связанная заметка останется." : ""}
      </Text>
      <DialogActions colors={colors} cancel={() => setConfirm(false)}>
        <Action label="Удалить свойство" danger icon="trash2" colors={colors} testID="property-confirm-delete" onPress={() => {
          if (repository.changeProperty(note.id, field, null)) close();
          else { setConfirm(false); setError("Свойство изменилось. Открой его заново."); }
        }} />
      </DialogActions>
    </Sheet>
  );
  const targetNote = target && "id" in target ? notes.get(target.id) : undefined;
  return (
    <Sheet title={field ? "Свойство" : "Новое свойство"} colors={colors} close={close} footer={
      <DialogActions colors={colors} cancel={close} mobileCancel={false}>
        <Action label={field ? "Сохранить" : "Добавить"} testID="property-save" colors={colors}
          disabled={!match || !!invalid || pendingSearch} primary onPress={save} />
      </DialogActions>
    }>
      <Field colors={colors} testID="property-name" placeholder="Название свойства" accessibilityLabel="Название свойства"
        maxLength={propertyNameLimit} autoFocus={!field} value={name} onChangeText={setName} />
      {!field && !match && !!suggestions.length && (
        <View style={controls.wrap}>
          {suggestions.map((item) => (
            <Choice key={item.name} label={item.name} colors={colors}
              onPress={() => { setName(item.name); setKind(item.kind); }} />
          ))}
        </View>
      )}
      {!field && <>
        <Text style={caption}>Тип значения</Text>
        <View style={controls.row}>
          <Segment colors={colors} value={kind} prefix="property-kind" emphasize
            options={(Object.keys(propertyKinds) as PropertyKind[]).map((key) => ({ key, label: propertyKinds[key] }))}
            onChange={(value) => {
              if (value === kind) return;
              if (value !== "note" || target) Keyboard.dismiss();
              setKind(value);
              setError("");
            }} />
        </View>
      </>}
      <Text style={caption}>{kind === "note" ? "Связанная заметка" : field ? propertyKinds[kind] : "Значение"}</Text>
      {(kind === "text" || kind === "number") && (
        <Field colors={colors} value={text} testID="property-value" placeholder={kind === "number" ? "Число" : "Значение"}
          accessibilityLabel="Значение свойства" maxLength={propertyTextLimit}
          multiline={kind === "text" && !!field} blurOnSubmit
          style={kind === "text" && field ? { height: 88, textAlignVertical: "top" } : undefined}
          keyboardType={kind === "number" ? "decimal-pad" : "default"} autoFocus={!!field}
          onChangeText={setText} onSubmitEditing={save} />
      )}
      {kind === "date" && <DateChoice colors={colors} prefix="property" value={date} allowClear onChange={setDate} />}
      {kind === "checkbox" && (
        <View style={controls.wrap}>
          <Choice label="Нет" colors={colors} selected={!checked} testID="property-no" onPress={() => setChecked(false)} />
          <Choice label="Да" colors={colors} selected={checked} testID="property-yes" onPress={() => setChecked(true)} />
        </View>
      )}
      {kind === "note" && (target ? (
        <View style={[controls.row, { borderRadius: 12, paddingLeft: 12, backgroundColor: colors.tool }]}>
          <Icon name={person || isPerson(targetNote) ? "user" : "file-text"} color={colors.muted} size={19} />
          <Text style={{ color: colors.text, fontSize: 16, flex: 1 }} numberOfLines={2}>
            {"create" in target ? "Новая заметка «" + target.create + "»" : targetNote ? sourceLabel(targetNote)
              : person ? "Новая заметка «" + person.title + "»" : "Заметка недоступна"}
          </Text>
          <IconButton name="x" colors={colors} label="Убрать связь" testID="property-clear-reference"
            onPress={() => { setTarget(null); setQuery(""); }} />
        </View>
      ) : (
        <View style={{ gap: 4 }}>
          <Field colors={colors} placeholder="Найти или создать заметку" accessibilityLabel="Найти или создать заметку"
            autoFocus={!!match}
            value={query} onChangeText={setQuery} maxLength={500} testID="property-search" />
          {title && !matches.some((n) => normalize(sourceLabel(n)) === normalize(title)) ? (
            <Action colors={colors} label={"Создать «" + title + "»"} icon="plus" testID="property-create-reference"
              onPress={() => { Keyboard.dismiss(); setTarget({ create: title }); }} />
          ) : null}
          {matches.map((item) => {
            const parent = notes.get(noteParentId(item) ?? "");
            return (
              <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={sourceLabel(item)}
                testID={"property-select-" + item.id}
                onPress={() => { Keyboard.dismiss(); setTarget({ id: item.id }); }}
                style={({ pressed }) => [controls.row, { minHeight: 44, padding: 7, borderRadius: 10, backgroundColor: pressed ? colors.tool : "transparent" }]}>
                <Icon name={isPerson(item) ? "user" : "file-text"} size={18} color={colors.muted} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontSize: 16 }} numberOfLines={1}>{sourceLabel(item)}</Text>
                  {parent && <Text style={caption} numberOfLines={1}>{sourceLabel(parent)}</Text>}
                </View>
              </Pressable>
            );
          })}
          {!!title && <ContactResults colors={colors} query={title} exclude={note.id} omit={matches.map(item => item.id)}
            choose={choice => { Keyboard.dismiss(); setTarget({ id: choice.target.id, person: choice }); setError(""); }} />}
        </View>
      ))}
      {!!(invalid || error) && (
        <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 14 }}>{invalid || error}</Text>
      )}
      {field && <Action label="Удалить свойство" danger icon="trash2" colors={colors} testID="property-delete"
        onPress={() => { Keyboard.dismiss(); setConfirm(true); }} />}
    </Sheet>
  );
}
