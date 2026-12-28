import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  NativeModules,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";
import { Action, controls, DialogActions, Field, Sheet } from "./Controls";
import { SettingsRow } from "./SettingsRow";
import { haptic, Icon, IconButton } from "./Ui";
import type { AppColors } from "./theme";
import {
  CloudClient,
  errorLabel,
  targetId,
  type PublishTarget,
} from "./cloud-client";
import {
  linkAddress,
  loginPattern,
  validLogin,
  newerVersions,
  slugPattern,
  type PublicProfile,
  type ShareStatus,
} from "./sharing";
import type { NotesRepository } from "./repository";
import { summarize } from "./history";
import type { Note } from "./model";

export function usePublication(
  repository: NotesRepository,
  client: CloudClient | undefined,
  note: Note | null,
  history: boolean,
) {
  const [state, setState] = useState<{ id: string; status: ShareStatus }>();
  const generation = useRef(0);
  const id = note?.id;
  const revision = note?.revision;
  useEffect(() => {
    if (!client || !id || !revision) return;
    const refresh = () => {
      const request = ++generation.current;
      void client
        .status("note", id)
        .then((status) => {
          if (request === generation.current) setState({ id, status });
        })
        .catch(() => {});
    };
    refresh();
    const sub = AppState.addEventListener("change", (value) => {
      if (value === "active") refresh();
    });
    if (Platform.OS === "web") window.addEventListener("focus", refresh);
    return () => {
      generation.current++;
      sub.remove();
      if (Platform.OS === "web") window.removeEventListener("focus", refresh);
    };
  }, [client, id, revision, history]);
  const status = state?.id === id ? state?.status : undefined;
  const active = status?.publication;
  const pending =
    active &&
    id &&
    status.revision === revision &&
    repository.transferSummary().pending.includes(id);
  return {
    publication: active
      ? pending
        ? { ...active, ahead: active.ahead + 1 }
        : active
      : undefined,
    update: (status: ShareStatus) => {
      generation.current++;
      if (id) setState({ id, status });
    },
  };
}

export function LoginRow({
  client,
  colors,
}: {
  client: CloudClient;
  colors: AppColors;
}) {
  const [profile, setProfile] = useState<PublicProfile>();
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void client
      .profile()
      .then((p) => {
        if (active) setProfile(p);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [client]);
  const login = draft?.trim().toLowerCase() ?? "";
  const close = () => {
    if (!busy) setDraft(undefined);
  };
  async function edit() {
    setError("");
    setBusy(true);
    setDraft(profile?.login ?? "");
    try {
      const current = await client.profile();
      setProfile(current);
      setDraft(current.login);
    } catch (e) {
      setError(errorLabel(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!profile || busy || login === profile.login || !validLogin(login))
      return;
    setBusy(true);
    try {
      setProfile(await client.renameLogin(profile.login, login));
      setDraft(undefined);
      haptic();
    } catch (e) {
      setError(errorLabel(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SettingsRow
        colors={colors}
        label="Публичный логин"
        value={profile?.login}
        icon="globe2"
        tile="search"
        testID="public-login"
        onPress={edit}
      />
      {draft !== undefined && (
        <Sheet title="Публичный логин" colors={colors} close={close}>
          <Text style={{ color: colors.muted, lineHeight: 20 }}>
            Логин входит в адрес каждой опубликованной заметки и файла.
          </Text>
          {profile && (
            <>
              <Text style={{ color: colors.muted }}>{profile.origin}/</Text>
              <Field
                draft
                colors={colors}
                value={draft}
                testID="login-field"
                accessibilityLabel="Логин для ссылок"
                maxLength={32}
                editable={!busy}
                autoCorrect={false}
                autoCapitalize="none"
                onChangeText={(value) => {
                  setDraft(value);
                  setError("");
                }}
                onSubmitEditing={save}
              />
              <Text
                style={{ color: colors.muted, fontSize: 13, lineHeight: 19 }}
              >
                {loginPattern.test(login) && !validLogin(login)
                  ? "Этот логин зарезервирован. Выбери другой."
                  : "От 3 до 32 латинских букв и цифр. Внутри можно поставить дефис или подчёркивание."}
              </Text>
              {profile.login !== login && (
                <Text style={{ color: colors.text, lineHeight: 20 }}>
                  Старые ссылки перестанут работать. Понадобится отправить
                  новые.
                </Text>
              )}
            </>
          )}
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: colors.danger }}>
              {error}
            </Text>
          )}
          {busy && <ActivityIndicator color={colors.accent} />}
          {profile ? (
            <DialogActions colors={colors} cancel={close}>
              <Action
                label="Сохранить логин"
                primary
                testID="login-save"
                colors={colors}
                onPress={save}
                disabled={busy || !validLogin(login) || profile.login === login}
              />
            </DialogActions>
          ) : (
            !busy && <Action colors={colors} label="Повторить" onPress={edit} />
          )}
        </Sheet>
      )}
    </>
  );
}

export function PublicLinkSheet({
  client,
  colors,
  target,
  repository,
  close,
  onChange,
}: {
  client: CloudClient;
  colors: AppColors;
  target: PublishTarget;
  repository?: NotesRepository;
  close: () => void;
  onChange: (status: ShareStatus) => void;
}) {
  const [status, setStatus] = useState<ShareStatus>();
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useRef(0);
  const id = targetId(target);
  const title =
    target.kind === "note" ? target.note.title || "Без названия" : target.name;
  useEffect(() => {
    const next = ++request.current;
    setBusy(true);
    setError("");
    setCopied(false);
    void (async () => {
      if (
        target.kind === "note" &&
        repository &&
        (repository.transferSummary().pending.includes(id) ||
          (target.versionId &&
            repository
              .localHistory(id)
              .some(
                (entry) =>
                  entry.id === target.versionId && summarize(entry).local,
              )))
      ) {
        await repository.flush();
        await repository.sync();
      }
      const result = await client.status(
        target.kind,
        id,
        target.kind === "note" ? target.versionId : undefined,
      );
      if (next !== request.current) return;
      setStatus(result);
      setSlug(result.suggested);
    })()
      .catch((e) => {
        if (next === request.current) setError(errorLabel(e));
      })
      .finally(() => {
        if (next === request.current) setBusy(false);
      });
    return () => {
      ++request.current;
    };
  }, [id, client, refresh]);
  const active = status?.publication;
  const version =
    target.kind === "note"
      ? (target.versionId ?? status?.currentVersionId)
      : null;
  const differs =
    !!active && target.kind === "note" && active.versionId !== version;
  const changed = !!active && active.slug !== slug.trim();
  const valid = slugPattern.test(slug.trim().normalize("NFC").toLowerCase());
  const link = active && status ? linkAddress(status, active.slug) : "";
  async function copy() {
    try {
      if (Platform.OS === "web") await navigator.clipboard.writeText(link);
      else await NativeModules.DPInbox.copyNoteLink(link);
      haptic();
      setCopied(true);
      setError("");
    } catch {
      setError("Выдели и скопируй ссылку выше.");
    }
  }
  async function submit(action: "publish" | "rename" | "revoke") {
    if (!status || busy) return;
    const next = ++request.current;
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const result = await client.publish(target, status, slug, action);
      if (request.current !== next) return;
      haptic();
      setStatus(result);
      setSlug(result.suggested);
      onChange(result);
      if (action === "revoke") close();
    } catch (e) {
      setError(errorLabel(e));
    } finally {
      if (request.current === next) {
        setBusy(false);
        setConfirm(false);
      }
    }
  }
  return (
    <Sheet
      colors={colors}
      close={() => {
        if (!busy || !status) close();
      }}
      title={confirm ? "Закрыть доступ?" : "Публичная ссылка"}
    >
      <View style={[controls.row, { gap: 10 }]}>
        <Icon
          name={target.kind === "file" ? "file" : "file-text"}
          color={colors.muted}
          size={20}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text
            numberOfLines={2}
            style={{ color: colors.text, fontWeight: "600", fontSize: 16 }}
          >
            {title}
          </Text>
          {target.kind === "note" && (
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {target.versionId
                ? "Версия от " +
                  new Date(target.note.updatedAt).toLocaleString("ru")
                : "Текущая версия"}
            </Text>
          )}
        </View>
      </View>
      {busy && <ActivityIndicator color={colors.accent} />}
      {confirm ? (
        <>
          <Text style={{ color: colors.text, lineHeight: 21 }}>
            По этой ссылке больше нельзя будет{" "}
            {target.kind === "file"
              ? "скачать файл"
              : "открыть заметку и её вложения"}
            .
          </Text>
          <DialogActions colors={colors} cancel={() => setConfirm(false)}>
            <Action
              danger
              colors={colors}
              label="Закрыть доступ"
              testID="link-confirm-revoke"
              disabled={busy}
              onPress={() => submit("revoke")}
            />
          </DialogActions>
        </>
      ) : (
        status && (
          <>
            {active ? (
              <>
                <View
                  style={{
                    backgroundColor: colors.limeSoft,
                    borderRadius: 12,
                    padding: 12,
                    gap: 5,
                  }}
                >
                  <View style={[controls.row, { gap: 7 }]}>
                    <Icon name="globe2" color={colors.text} size={17} />
                    <Text
                      style={{
                        color: colors.text,
                        fontWeight: "600",
                        flexShrink: 1,
                      }}
                      testID="link-active"
                    >
                      {target.kind === "file"
                        ? "Файл опубликован"
                        : differs
                          ? "Опубликована другая версия"
                          : "Эта версия опубликована"}
                    </Text>
                  </View>
                  {active.ahead > 0 && (
                    <Text style={{ color: colors.text }}>
                      {newerVersions(active.ahead)}
                    </Text>
                  )}
                  <Text
                    selectable
                    testID="public-url"
                    style={{ color: colors.text, fontSize: 15, lineHeight: 21 }}
                  >
                    {link}
                  </Text>
                  <View
                    style={[controls.row, { justifyContent: "space-between" }]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      testID="link-copy"
                      onPress={copy}
                      style={{
                        minHeight: 44,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <Icon
                        name={copied ? "check" : "link2"}
                        size={18}
                        color={colors.text}
                      />
                      <Text style={{ color: colors.text, fontWeight: "600" }}>
                        {copied ? "Скопировано" : "Скопировать"}
                      </Text>
                    </Pressable>
                    <IconButton
                      name="arrow-up-right"
                      colors={colors}
                      label="Открыть ссылку"
                      testID="link-open"
                      onPress={() => {
                        const address = linkAddress(
                          status,
                          encodeURIComponent(active.slug),
                        );
                        if (Platform.OS === "web")
                          window.open(address, "_blank", "noopener,noreferrer");
                        else
                          void Linking.openURL(address).catch(() =>
                            setError("Не удалось открыть ссылку."),
                          );
                      }}
                    />
                  </View>
                </View>
              </>
            ) : (
              <Text style={{ color: colors.muted, lineHeight: 21 }}>
                {target.kind === "note"
                  ? "По ссылке будут видны текст, фото, аудио и файлы этой версии. Обсуждение и новые правки останутся закрытыми."
                  : "Любой, у кого есть ссылка, сможет скачать файл. Остальные файлы и папки останутся закрыты."}
              </Text>
            )}
            <View style={{ gap: 6 }}>
              <Text
                style={{ color: colors.muted, fontSize: 14 }}
                numberOfLines={1}
              >
                {status.origin}/{status.login}/
              </Text>
              <Field
                draft
                colors={colors}
                accessibilityLabel="Адрес публикации"
                testID="link-slug"
                autoCorrect={false}
                value={slug}
                onChangeText={(value) => {
                  setSlug(value);
                  setError("");
                  setCopied(false);
                }}
                editable={!busy}
                autoCapitalize="none"
                placeholder="название"
              />
              {!valid && (
                <Text style={{ color: colors.muted, fontSize: 13 }}>
                  До 100 букв и цифр. Можно использовать дефис, точку и
                  подчёркивание.
                </Text>
              )}
              {changed && (
                <Text style={{ color: colors.muted, fontSize: 13 }}>
                  Прежняя ссылка перестанет работать.
                </Text>
              )}
            </View>
            {changed && (
              <Action
                colors={colors}
                label="Сохранить адрес"
                icon="check"
                testID="link-rename"
                primary
                disabled={busy || !valid}
                onPress={() => submit("rename")}
              />
            )}
            {(!active || differs) && (
              <Action
                colors={colors}
                label={!active ? "Опубликовать" : "Опубликовать эту версию"}
                icon="globe2"
                primary={!changed}
                disabled={busy || !valid}
                testID="link-publish"
                onPress={() => submit("publish")}
              />
            )}
            {active && (
              <Action
                colors={colors}
                label="Снять с публикации"
                icon="lock-keyhole"
                danger
                disabled={busy}
                testID="link-revoke"
                onPress={() => setConfirm(true)}
              />
            )}
          </>
        )
      )}
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={{ color: colors.danger, lineHeight: 20 }}
        >
          {error}
        </Text>
      )}
      {!!error && !busy && (
        <Action
          colors={colors}
          label="Обновить данные"
          icon="refresh-cw"
          onPress={() => setRefresh((x) => x + 1)}
        />
      )}
    </Sheet>
  );
}
