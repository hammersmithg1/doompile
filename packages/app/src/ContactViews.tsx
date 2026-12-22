import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform, Switch, Text, View } from "react-native";
import { Action, Choice, controls, Sheet } from "./Controls";
import { SettingsRow } from "./SettingsRow";
import { ContactDirectory, canReadContacts, type PhoneContact } from "./contacts";
import { isPerson, type PersonTarget } from "./person-model";
import { sourceLabel } from "./library";
import { uuid, type Note } from "./model";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { Icon } from "./Ui";

const driver = Platform.OS === "ios" ? NativeModules.DPContacts : undefined;

const People = createContext<{
  directory: ContactDirectory; repository: NotesRepository; notes: ReadonlyMap<string, Note>;
} | undefined>(undefined);

export function PeopleProvider({ children, repository, notes }: {
  children: ReactNode; repository: NotesRepository; notes: ReadonlyMap<string, Note>;
}) {
  const directory = useMemo(() => new ContactDirectory(repository.storage, repository.key, driver), [repository]);
  const value = useMemo(() => ({ directory, repository, notes }), [directory, repository, notes]);
  useEffect(() => {
    if (!driver) return;
    void directory.load();
    const app = AppState.addEventListener("change", status => {
      if (status === "active") void directory.refresh();
      else if (status === "background" && directory.snapshot().ready) directory.invalidate();
    });
    const changes = new NativeEventEmitter(driver).addListener("DoompileContactsChanged", () => {
      if (AppState.currentState === "active") void directory.refresh();
    });
    return () => { app.remove(); changes.remove(); directory.invalidate(); };
  }, [directory]);
  return <People.Provider value={value}>{children}</People.Provider>;
}

export function usePeople() {
  const people = useContext(People);
  if (!people) throw new Error("Missing people provider");
  return people;
}
export function useDirectory() {
  const { directory } = usePeople();
  return useSyncExternalStore(directory.subscribe, directory.snapshot, directory.snapshot);
}

export type PersonChoice = {
  target: PersonTarget; title: string;
  contact?: { id: string; revision: number; previous?: string };
};

/** A pending selection must not be materialized after an access change. */
export function allowedChoice(directory: ContactDirectory, value?: PersonChoice | null) {
  const current = directory.snapshot();
  return !value?.contact || (canReadContacts(current) && value.contact.revision === current.revision &&
    current.links.get(value.contact.id) === value.contact.previous);
}
export function bindChoice(directory: ContactDirectory, choice?: PersonChoice | null) {
  if (choice?.contact) directory.bind(choice.contact.id, choice.target.id, choice.contact.previous);
}

export function ContactSettingsRow({ colors }: { colors: AppColors }) {
  const [open, setOpen] = useState(false);
  const { ready, enabled, access, error, busy } = useDirectory();
  if (!driver) return null;
  const value = !ready || busy ? "…" : error ? "Проверить" : !enabled ? "Выкл." :
    access === "limited" ? "Выбранные" : access === "authorized" ? "Вкл." : "Нет доступа";
  return (
    <>
      <SettingsRow colors={colors} icon="user" tile="contacts" label="Контакты iPhone"
        value={value} alert={!!error || (enabled && access === "denied")} testID="settings-contacts"
        onPress={() => setOpen(true)} />
      {open && (
        <Sheet colors={colors} title="Поиск контактов" close={() => setOpen(false)}>
          <ContactSettings colors={colors} />
        </Sheet>
      )}
    </>
  );
}

export function ContactSettings({ colors }: { colors: AppColors }) {
  const { directory } = usePeople();
  const status = useDirectory();
  const [unavailable, setUnavailable] = useState(false);
  if (!driver) return null;
  const { enabled, access, error } = status;
  const help = error || (!enabled ? "Ищи в контактах на iPhone. В заметки попадут только выбранные имена и данные." :
    status.busy ? "Проверяем доступ…" :
    access === "denied" ? "Разреши доступ к контактам в настройках iOS." :
    access === "restricted" ? "Доступ к контактам ограничен на этом устройстве." :
    access === "undetermined" ? "Нужно разрешить доступ к контактам." :
    (access === "limited" ? "Доступны выбранные контакты. " : "") +
    "Поиск работает на iPhone. При отключении сохранённые заметки останутся.");
  return (
    <View>
      <View style={[controls.row, { minHeight: 50, gap: 14 }]}>
        <Icon name="user" color={colors.text} />
        <Text style={{ flex: 1, fontSize: 17, color: colors.text }}>Контакты iPhone</Text>
        <Switch testID="contacts-toggle" accessibilityLabel="Контакты iPhone" value={enabled}
          disabled={!status.ready} onValueChange={value => { setUnavailable(false); directory.setEnabled(value); }}
          trackColor={{ false: colors.line, true: colors.accent }} thumbColor={colors.text} />
      </View>
      <View style={{ marginLeft: 36, gap: 5 }}>
        <Text accessibilityRole={error ? "alert" : undefined} testID={!enabled ? "contacts-off" :
          canReadContacts(status) ? "contacts-granted" : "contacts-status"}
          style={{ color: error ? colors.danger : colors.muted, fontSize: 13, lineHeight: 18 }}>
          {unavailable ? "Открой настройки iOS вручную и выбери Doompile." : help}
        </Text>
        {error ? <Choice colors={colors} label="Повторить" onPress={() => directory.retry()} /> :
          enabled && (access === "limited" || access === "denied") ? (
            <Choice label={access === "limited" ? "Изменить выбор" : "Настройки iOS"} colors={colors} testID="contacts-settings"
              onPress={() => { void Linking.openSettings().catch(() => setUnavailable(true)); }} />
          ) : enabled && access === "undetermined" ? (
            <Choice label="Разрешить доступ" colors={colors} onPress={() => void directory.refresh(true)} />
          ) : null}
      </View>
    </View>
  );
}

export function useContacts(query: string, ids?: string[], limit = 12) {
  const { directory } = usePeople();
  const state = useDirectory();
  const active = canReadContacts(state) && (ids === undefined || ids.length > 0);
  const key = active ? JSON.stringify([state.revision, query, ids, limit]) : "";
  const [result, setResult] = useState<{ key: string; rows: PhoneContact[]; error?: boolean }>();
  useEffect(() => {
    if (!key) { setResult(undefined); return; }
    let ignore = false;
    const run = () => {
      void directory.search(query, ids, limit).then(
        rows => { if (!ignore) setResult({ key, rows }); },
        () => { if (!ignore) setResult({ key, rows: [], error: true }); },
      );
    };
    const timer = setTimeout(run, query ? 160 : 0);
    return () => { ignore = true; clearTimeout(timer); };
  }, [key, directory]);
  return {
    active, links: state.links,
    rows: result?.key === key ? result.rows : [],
    error: result?.key === key && result.error,
    ready: active && result?.key === key,
    revision: state.revision,
  };
}

export function ContactResults({ query, colors, exclude, choose, bind, omit = [] }: {
  query: string; colors: AppColors; exclude?: string;
  choose?: (value: PersonChoice) => void; bind?: (contact: PhoneContact) => void;
  omit?: string[];
}) {
  const { directory, notes } = usePeople();
  const [max, setMax] = useState(8);
  const { rows, links, error, ready, revision } = useContacts(query, undefined, max + 1);
  if (!ready) return null;
  if (error) return <Action colors={colors} icon="refresh-cw" label="Повторить поиск контактов" onPress={() => void directory.refresh()} />;
  const seen = new Set(omit);
  const matches = rows.slice(0, max).flatMap(contact => {
    const linked = notes.get(links.get(contact.id) ?? "");
    const person = isPerson(linked) ? linked : undefined;
    if (person && (person.id === exclude || (!bind && seen.has(person.id)))) return [];
    if (person) seen.add(person.id);
    return [{ contact, person }];
  });
  return (
    <View>
      <Text testID="contacts-index-ready" style={[controls.caption, { color: colors.muted, marginVertical: 6 }]}>Контакты iPhone</Text>
      {matches.map(({ contact, person }, i) => <Action
        key={contact.id} icon={person ? "user" : "smartphone"} testID={"contact-result-" + i}
        colors={colors} label={person && !bind ? sourceLabel(person) : contact.name}
        detail={person ? bind ? "Связан с «" + sourceLabel(person) + "»" : contact.name : contact.hint}
        onPress={() => {
          if (revision !== directory.snapshot().revision) return;
          if (bind) return bind(contact);
          if (person) return choose?.({ target: { id: person.id }, title: sourceLabel(person) });
          choose?.({ title: contact.name, target: { id: uuid(), create: contact.name },
            contact: { id: contact.id, revision, previous: links.get(contact.id) } });
        }}
      />)}
      {!matches.length && rows.length <= max && <Text style={{ color: colors.muted, fontSize: 14 }}>
        {query ? "Других совпадений нет" : "Нет доступных контактов"}
      </Text>}
      {rows.length > max && max < 99 && <Action colors={colors} label="Ещё контакты" onPress={() => setMax(n => Math.min(99, n + 20))} />}
      {rows.length > max && max === 99 && <Text style={{ color: colors.muted }}>Уточни запрос, чтобы найти контакт</Text>}
    </View>
  );
}
