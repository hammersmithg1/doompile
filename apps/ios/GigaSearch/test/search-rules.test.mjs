import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const resources = new URL("../Resources/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", resources), "utf8"));
import { redirectRules, searchQuery } from "../Resources/routing.mjs";

const matchers = JSON.parse(await readFile(new URL("search-rules.json", resources), "utf8"));
const routeURL = "safari-web-extension://doompile-test/route.html";
const rules = redirectRules(matchers, routeURL);

function redirect(url, resourceType = "main_frame") {
  for (const rule of rules) {
    if (!rule.condition.resourceTypes.includes(resourceType)) continue;
    const match = new RegExp(rule.condition.regexFilter).exec(url);
    if (match) {
      return rule.action.redirect.regexSubstitution.replace(/\\([0-9])/g, (_, group) => match[Number(group)] ?? "");
    }
  }
  return null;
}

const searchURLs = [
  ...["com", "ru", "co.uk", "de", "fr", "com.tr", "kz"].flatMap((tld) => [
    `https://www.google.${tld}/search?q=`,
    `https://google.${tld}/search?q=`,
  ]),
  "https://bing.com/search?q=",
  "https://www.bing.com/search?q=",
  "https://duckduckgo.com/?q=",
  "https://www.duckduckgo.com/?q=",
  "https://search.yahoo.com/search?p=",
  "https://yandex.ru/search/?text=",
  "https://www.yandex.ru/search/?text=",
  "https://yandex.com/search/?text=",
  "https://www.yandex.com/search/?text=",
  "https://ya.ru/search/?text=",
  "https://www.ya.ru/search/?text=",
  ...["yandex.ru", "yandex.com", "ya.ru"].flatMap((host) => [
    `https://${host}/search/touch/?clid=1906591&text=`,
    `https://www.${host}/search/touch/?clid=1906591&text=`,
  ]),
  "https://www.ecosia.org/search?q=",
  "https://ecosia.org/search?q=",
];

test("routes every supported Safari search URL to the local decision page", () => {
  for (const base of searchURLs) {
    assert.equal(redirect(`${base}hello`), `${routeURL}#source=${base}hello`, base);
    assert.equal(searchQuery(`${base}hello`, matchers), "hello", base);
  }
});

test("preserves encoded Unicode and punctuation without adding tracking parameters", () => {
  const query = "погода в Москве 🧑‍🚀 + & # ? = 100% / ☕";
  const encoded = new URLSearchParams({ q: query }).toString().slice(2);
  for (const base of searchURLs) {
    const result = redirect(`${base}${encoded}&client=safari&source=addressbar#old-fragment`);
    assert.equal(result, `${routeURL}#source=${base}${encoded}&client=safari&source=addressbar#old-fragment`, base);
    assert.equal(searchQuery(result.slice(`${routeURL}#source=`.length), matchers), query, base);
  }
});

test("finds the search parameter at any query position with exact parameter boundaries", () => {
  for (const [source, expected] of [
    ["https://www.google.com/search?client=safari&q=hello+world&ie=UTF-8", "hello+world"],
    ["https://www.google.com/search?client=safari&q=first&q=second", "first"],
    ["https://www.google.com/search?oq=old&q=new", "new"],
    ["https://search.yahoo.com/search?fr=iphone&p=hello%26world", "hello%26world"],
    ["https://ya.ru/search?lr=213&text=test&clid=123", "test"],
    ["https://duckduckgo.com/?t=iphone&ia=web&q=last", "last"],
  ]) {
    assert.equal(redirect(source), `${routeURL}#source=${source}`, source);
    assert.equal(searchQuery(source, matchers), new URLSearchParams(`q=${expected}`).get("q"), source);
  }
});

test("does not redirect unrelated pages, empty queries, fragments, or lookalike domains", () => {
  for (const source of [
    "https://www.google.com/",
    "https://www.google.com/search",
    "https://www.google.com/search?q=",
    "https://www.google.com/search?client=safari&q=&ie=UTF-8",
    "https://www.google.com/search?oq=hello",
    "https://www.google.com/search?Q=hello",
    "https://www.google.com/search?continue=x#q=hello",
    "https://www.google.com/accounts?q=hello",
    "https://accounts.google.com/search?q=hello",
    "https://mail.google.com/search?q=hello",
    "https://www.google.com/searching?q=hello",
    "https://www.google.com.evil.example/search?q=hello",
    "https://evil.example/?url=https://www.google.com/search?q=hello",
    "https://www.google.com@evil.example/search?q=hello",
    "https://www.googleXcom/search?q=hello",
    "https://www.google.com/search?image=cat.png",
    "https://bing.com/images/search?q=hello",
    "https://duckduckgo.com/about?q=hello",
    "https://yandex.ru/images/search?text=hello",
    "https://yandex.ru/search/?q=hello",
    ...["yandex.ru", "yandex.com", "ya.ru"].flatMap((host) => [
      `https://${host}/images/search/touch/?text=hello`,
      `https://www.${host}/search/touch/extra?text=hello`,
      `https://${host}/search/touching/?text=hello`,
      `https://www.${host}/search/touch/?clid=1906591&text=`,
    ]),
    "https://search.yahoo.com/search?q=hello",
    "https://giga.chat/#doompile-search=hello",
    "http://www.google.com/search?q=hello",
  ]) {
    assert.equal(redirect(source), null, source);
  }
});

test("never redirects subresources, frames, or suggestion requests", () => {
  for (const resource of ["sub_frame", "xmlhttprequest", "image", "script", "ping", "other"]) {
    for (const base of searchURLs) assert.equal(redirect(`${base}hello`, resource), null, `${resource}: ${base}`);
  }
});

test("manifest requests one global grant without per-site content declarations", async () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(typeof manifest.description, "string");
  assert.ok(manifest.description.length > 0 && manifest.description.length <= 112,
    "App Store Safari descriptions must contain at most 112 characters");
  assert.deepEqual(manifest.host_permissions, ["<all_urls>"]);
  assert.ok(manifest.permissions.includes("nativeMessaging"));
  assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
  assert.deepEqual(manifest.background, { service_worker: "background.js", type: "module" });
  assert.equal(manifest.chrome_settings_overrides, undefined);
  assert.deepEqual(manifest.content_scripts, [{
    matches: ["<all_urls>"], js: ["navigation-intent.js", "handoff.js"],
    run_at: "document_start", all_frames: false,
  }]);
  assert.equal(manifest.declarative_net_request, undefined, "no old always-enabled GigaChat rules");
  assert.ok(manifest.web_accessible_resources[0].resources.includes("route.html"));
  assert.equal(new Set(rules.map((rule) => rule.id)).size, rules.length);
  for (const rule of rules) {
    assert.deepEqual(rule.condition.resourceTypes, ["main_frame"]);
    assert.equal(rule.action.type, "redirect");
    assert.ok(rule.condition.regexFilter.startsWith("^(https://"));
    assert.ok(rule.condition.regexFilter.endsWith("$"));
    // Safari validates DNR filters with WebCore's URLFilterParser, which rejects
    // alternation, assertions and counted repetitions despite JS/RE2 support.
    assert.doesNotMatch(rule.condition.regexFilter, /(^|[^\\])\|/);
    assert.doesNotMatch(rule.condition.regexFilter, /\(\?[=!<]|\{\d/);
    assert.equal(rule.action.redirect.regexSubstitution, `${routeURL}#source=\\1`);
  }
  for (const [size, file] of Object.entries(manifest.icons)) {
    const icon = await readFile(new URL(file, resources));
    const brand = await readFile(new URL(`../../../../packages/design/dist/app-${size}.png`, import.meta.url));
    assert.deepEqual(icon, brand, `extension icon ${size} uses the generated Doompile icon`);
  }
});
