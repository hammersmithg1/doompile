(() => {
  "use strict";

  const RULESET_ID = "giga_search";
  const control = document.getElementById("search-enabled");
  const status = document.getElementById("status");
  const api = globalThis.browser ?? globalThis.chrome;
  let enabled = false;

  function showState() {
    control.checked = enabled;
    status.dataset.error = "false";
    status.textContent = enabled
      ? "Включено для сайтов, которым вы разрешили доступ."
      : "Выключено. Safari использует обычный поиск.";
  }

  async function load() {
    try {
      const rulesets = await api.declarativeNetRequest.getEnabledRulesets();
      enabled = rulesets.includes(RULESET_ID);
      showState();
      control.disabled = false;
    } catch {
      status.dataset.error = "true";
      status.textContent = "Не удалось прочитать настройку. Откройте расширение ещё раз.";
    }
  }

  control.addEventListener("change", async () => {
    const requested = control.checked;
    control.disabled = true;
    status.dataset.error = "false";
    status.textContent = "Сохраняем настройку…";
    try {
      await api.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds: requested ? [RULESET_ID] : [],
        disableRulesetIds: requested ? [] : [RULESET_ID],
      });
      enabled = requested;
      showState();
    } catch {
      control.checked = enabled;
      status.dataset.error = "true";
      status.textContent = "Не удалось сохранить настройку. Попробуйте ещё раз.";
    } finally {
      control.disabled = false;
    }
  });

  void load();
})();
