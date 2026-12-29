import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform, Switch, Text, View } from "react-native";
import { Action, Choice, controls, Sheet } from "./Controls";
import { SettingsRow } from "./SettingsRow";
import { ContactDirectory, canReadContacts, hasContactAccess, type PhoneContact } from "./contacts";
import { isPerson, type PersonTarget } from "./person-model";
import { sourceLabel } from "./library";
import type { Note } from "./model";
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
  const directory = useMemo(() => new ContactDirectory(repository, driver), [repository]);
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
  useEffect(() => {
    if (driver) directory.reconcile();
  }, [directory, notes]);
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

/** Asking for the first iOS grant belongs to an explicit visit to People.
 * Assignment, ordinary search and a cold Daily launch must stay quiet. */
export function DirectoryAccess({ colors }: { colors: AppColors }) {
  const { directory } = usePeople();
  const status = useDirectory();
  useEffect(() => {
    if (status.enabled && !status.busy && !status.approved && status.access === "undetermined")
      void directory.refresh(true);
  }, [directory, status]);
  return driver && (!canReadContacts(status) || status.error) ? <ContactSettings colors={colors} /> : null;
}

export type PersonChoice = { target: PersonTarget; title: string };

export function ContactSettingsRow({ colors }: { colors: AppColors }) {
  const [open, setOpen] = useState(false);
  const { ready, enabled, access, error, busy, approved } = useDirectory();
  if (!driver) return null;
  const value = error ? "Проверить" : !ready || busy ? "…" : !enabled ? "Выкл." :
    access === "undetermined" ? "Разрешить" :
    !approved && hasContactAccess(access) ? "Подтвердить" :
    access === "limited" ? "Выбранные" : access === "authorized" ? "Вкл." : "Нет доступа";
  return (
    <>
      <SettingsRow colors={colors} icon="user" label="Контакты iPhone"
        value={value} alert={!!error || (enabled && access === "denied")} testID="settings-contacts"
        onPress={() => setOpen(true)} />
      {open && (
        <Sheet colors={colors} title="Синхронизация контактов" close={() => setOpen(false)}>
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
  const disclosure = "Для каждого доступного контакта появится заметка с именем в этом аккаунте. Номера и почта останутся на iPhone.";
  const help = error || (!enabled ? disclosure :
    status.busy ? "Обновляем список людей…" :
    access === "denied" ? "Разреши доступ к контактам в настройках iOS." :
    access === "restricted" ? "Доступ к контактам ограничен на этом устройстве." :
    !canReadContacts(status) ? disclosure :
    (access === "limited" ? "Только выбранные контакты. " : "") +
    "Имена синхронизируются с заметками. При отключении заметки останутся.");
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
          enabled && !status.busy && <>
            {(access === "undetermined" || (hasContactAccess(access) && !status.approved)) &&
              <Choice label={access === "undetermined" ? "Разрешить доступ" : "Синхронизировать имена"}
                colors={colors} testID="contacts-confirm" onPress={() => void directory.refresh(true)} />}
            {(access === "limited" || access === "denied") &&
              <Choice label={access === "limited" ? "Изменить выбор" : "Настройки iOS"} colors={colors} testID="contacts-settings"
                onPress={() => { void Linking.openSettings().catch(() => setUnavailable(true)); }} />}
            {canReadContacts(status) && <Choice colors={colors} label="Обновить сейчас" testID="contacts-sync"
              onPress={() => void directory.refresh()} />}
          </>}
      </View>
    </View>
  );
}

const noContacts: PhoneContact[] = [];
export function useContacts(query: string, ids?: string[], limit = 12) {
  const { directory } = usePeople();
  const state = useDirectory();
  const active = canReadContacts(state) && !state.busy && (ids === undefined || ids.length > 0);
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
    rows: result?.key === key ? result.rows : noContacts,
    error: result?.key === key && result.error,
    ready: active && result?.key === key,
    revision: state.revision,
  };
}

/** Phone and email hits augment the ordinary note list. They never add a
 * second row or a second note for a person with multiple linked contacts. */
export function useContactHits(query: string) {
  const { rows, links } = useContacts(query, query ? undefined : [], 100);
  return useMemo(() => {
    const hits = new Map<string, PhoneContact>();
    for (const contact of rows) {
      const id = links.get(contact.id);
      if (id && !hits.has(id)) hits.set(id, contact);
    }
    return hits;
  }, [rows, links]);
}

export function ContactResults({ query, colors, exclude, bind }: {
  query: string; colors: AppColors; exclude: string; bind: (contact: PhoneContact) => void;
}) {
  const { directory, notes } = usePeople();
  const [max, setMax] = useState(8);
  const { rows, links, error, ready, revision } = useContacts(query, undefined, max + 1);
  if (!ready) return null;
  if (error) return <Action colors={colors} icon="refresh-cw" label="Повторить поиск контактов" onPress={() => void directory.refresh()} />;
  const matches = rows.slice(0, max).filter(contact => links.get(contact.id) !== exclude);
  return (
    <View>
      {matches.map((contact, i) => {
        const owner = notes.get(links.get(contact.id) ?? "");
        const detail = isPerson(owner) ? "Связан с «" + sourceLabel(owner) + "»" : undefined;
        return <Action key={contact.id} icon="smartphone" testID={"contact-result-" + i}
          colors={colors} label={contact.name} detail={[contact.hint, detail].filter(Boolean).join(" · ")}
          onPress={() => { if (revision === directory.snapshot().revision) bind(contact); }} />;
      })}
      {!matches.length && rows.length <= max && <Text style={{ color: colors.muted, fontSize: 14 }}>
        {query ? "Других совпадений нет" : "Нет доступных контактов"}
      </Text>}
      {rows.length > max && max < 99 && <Action colors={colors} label="Ещё контакты" onPress={() => setMax(n => Math.min(99, n + 20))} />}
      {rows.length > max && max === 99 && <Text style={{ color: colors.muted }}>Уточни запрос, чтобы найти контакт</Text>}
    </View>
  );
}
