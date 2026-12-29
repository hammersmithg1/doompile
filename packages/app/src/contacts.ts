import { uuidPattern } from "./daily";
import type { NotesRepository } from "./repository";

export type ContactAccess = "authorized" | "limited" | "denied" | "restricted" | "undetermined";
export type PhoneContact = {
  id: string;
  name: string;
  hint?: string;
  phones?: string[];
  emails?: string[];
};
type ContactName = { id: string; noteId: string; name: string };
export interface ContactDriver {
  authorization(): Promise<ContactAccess>;
  requestAccess(): Promise<ContactAccess>;
  names(account: string): Promise<{ access: ContactAccess; items: ContactName[] }>;
  lookup(query: string, ids: string[], limit: number): Promise<{ access: ContactAccess; items: PhoneContact[] }>;
}

type State = {
  ready: boolean;
  enabled: boolean;
  approved: boolean;
  access?: ContactAccess;
  busy: boolean;
  error?: string;
  links: ReadonlyMap<string, string>;
  revision: number;
};

export const hasContactAccess = (access?: ContactAccess) => access === "authorized" || access === "limited";
export const canReadContacts = ({ enabled, approved, access }: State) =>
  enabled && approved && hasContactAccess(access);

const readFailure = "Не удалось открыть контакты. Повтори попытку.";
const writeFailure = "Не удалось сохранить настройки контактов на iPhone. Повтори попытку.";

/** System authorization covers the app, while sync consent, bindings and
 * explicit unlinks belong to one account on this iPhone. The previous grant
 * was for local lookups only and must not silently become an upload. */
export class ContactDirectory {
  private readonly key: string;
  private state: State = {
    enabled: false, approved: false, ready: false, busy: false, revision: 0, links: new Map(),
  };
  private ignored = new Set<string>();
  private listeners = new Set<() => void>();
  private request = 0;
  private writes = Promise.resolve();
  constructor(private repository: Pick<NotesRepository, "storage" | "key" | "load" | "syncContactNames" | "resolvePersonId" | "retryLocalWrite">,
              readonly driver?: ContactDriver) {
    this.key = "doompile:prefs:contacts:" + repository.key;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  async load() {
    if (!this.driver || this.state.ready) return;
    const token = ++this.request;
    try {
      const raw = await this.repository.storage.getItem(this.key);
      if (token !== this.request) return;
      const prefs = !raw ? { enabled: true, links: [] } : JSON.parse(raw);
      if (typeof prefs?.enabled !== "boolean" || !Array.isArray(prefs.links) ||
          (prefs.ignored !== undefined && (!Array.isArray(prefs.ignored) ||
            !prefs.ignored.every((id: unknown) => typeof id === "string" && id)))) throw new Error();
      const links = new Map<string, string>();
      for (const entry of prefs.links) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" ||
            !entry[0] || typeof entry[1] !== "string" || !uuidPattern.test(entry[1])) throw new Error();
        links.set(entry[0], entry[1]);
      }
      this.ignored = new Set(prefs.ignored ?? []);
      this.update({ ready: true, enabled: prefs.enabled, approved: prefs.approved === true, links, error: undefined });
      if (this.state.enabled) await this.refresh();
    } catch {
      if (token === this.request) this.update({ error: readFailure });
    }
  }
  private persist() {
    const { enabled, approved, links } = this.state;
    const value = JSON.stringify({ enabled, approved, links: [...links], ignored: [...this.ignored] });
    this.writes = this.writes.then(() => this.repository.storage.setItem(this.key, value))
      .then(() => { if (this.state.error === writeFailure) this.update({ error: undefined }); })
      .catch(() => this.update({ error: writeFailure }));
  }
  retry() {
    if (!this.state.ready) return void this.load();
    if (this.state.error === writeFailure) return this.persist();
    void this.refresh();
  }
  setEnabled(enabled: boolean) {
    if (!this.driver || !this.state.ready || enabled === this.state.enabled) return;
    this.invalidate();
    this.update({ enabled, error: undefined });
    if (enabled) void this.refresh(true);
    else this.persist();
  }
  invalidate() {
    this.request++;
    this.update({ access: undefined, busy: false, revision: this.state.revision + 1 });
  }
  async refresh(ask = false) {
    if (!this.driver || !this.state.enabled) return;
    const token = ++this.request;
    if (ask) {
      this.update({ approved: true });
      this.persist();
    }
    this.update({ busy: true, revision: this.state.revision + 1 });
    try {
      const access = await (ask ? this.driver.requestAccess() : this.driver.authorization());
      if (token !== this.request) return;
      const error = this.state.error === writeFailure ? writeFailure : undefined;
      if (!hasContactAccess(access) || !this.state.approved) {
        this.update({ access, error, busy: false });
        return;
      }
      this.update({ access, error });
      const [result] = await Promise.all([this.driver.names(this.repository.key), this.repository.load()]);
      if (token !== this.request) return;
      if (result.access !== access) {
        this.update({ access: result.access, busy: false, revision: this.state.revision + 1 });
        return;
      }
      const links = new Map(this.state.links);
      const names = new Map<string, string>();
      let changed = false;
      for (const item of result.items) {
        if (this.ignored.has(item.id) || !item.id || !uuidPattern.test(item.noteId)) continue;
        const id = this.repository.resolvePersonId(links.get(item.id) ?? item.noteId);
        if (id !== links.get(item.id)) {
          links.set(item.id, id);
          changed = true;
        }
        // A manual binding or a merge never hands ownership of the title
        // to another system contact, even if the primary name later changes.
        if (id === item.noteId) names.set(id, item.name);
      }
      this.repository.syncContactNames(names);
      if (changed) {
        this.update({ links });
        this.persist();
      }
      await this.repository.retryLocalWrite();
      if (token === this.request) this.update({ busy: false });
    } catch {
      if (token === this.request) this.update({ access: undefined, busy: false, error: readFailure });
    }
  }
  async search(query: string, ids: string[] = [], limit = 12) {
    if (!this.driver || !canReadContacts(this.state)) return [];
    const token = this.request;
    const { items, access } = await this.driver.lookup(query, ids, limit);
    if (token !== this.request) return [];
    if (access !== this.state.access) {
      this.invalidate();
      void this.refresh();
      return [];
    }
    return items;
  }
  bind(contact: string, noteId: string, previous?: string) {
    if (!canReadContacts(this.state) || !contact || !uuidPattern.test(noteId)) return false;
    const owner = this.state.links.get(contact);
    if (owner === noteId) return true;
    if (owner !== previous) return false;
    this.ignored.delete(contact);
    this.update({ links: new Map(this.state.links).set(contact, noteId) });
    this.persist();
    return true;
  }
  reconcile() {
    let links: Map<string, string> | undefined;
    for (const [contact, id] of this.state.links) {
      const target = this.repository.resolvePersonId(id);
      if (target !== id) (links ??= new Map(this.state.links)).set(contact, target);
    }
    if (!links) return;
    this.update({ links });
    this.persist();
  }
  unlink(noteId: string, contact?: string) {
    const links = new Map(this.state.links);
    for (const [id, person] of links) if (person === noteId && (!contact || contact === id)) {
      links.delete(id);
      this.ignored.add(id);
    }
    if (links.size === this.state.links.size) return;
    this.update({ links });
    this.persist();
  }
}
