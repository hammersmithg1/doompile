import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomUtils, parseDocument } from 'htmlparser2';
import { searchInstallConfig, type SearchInstallConfig } from '../default-search';

export async function publishedSearchInstallConfig(env: Record<string, string | undefined> = process.env): Promise<SearchInstallConfig> {
  const config = searchInstallConfig(env);
  if (!env.DOOMPILE_MACOS_RELEASES_DIR) return config;
  try {
    const [json, xml] = await Promise.all([
      readFile(join(env.DOOMPILE_MACOS_RELEASES_DIR, 'release.json'), 'utf8'),
      readFile(join(env.DOOMPILE_MACOS_RELEASES_DIR, 'appcast.xml'), 'utf8'),
    ]);
    if (json.length > 20000 || xml.length > 100000) return config;
    const manifest = JSON.parse(json);
    const document = parseDocument(xml, { xmlMode: true });
    const channel = DomUtils.findOne(tag => tag.name === 'channel', document.children);
    const item = channel && DomUtils.findOne(tag => tag.name === 'item', channel.children, false);
    const version = item && DomUtils.findOne(tag => tag.name === 'sparkle:version', item.children, false);
    const enclosure = item && DomUtils.findOne(tag => tag.name === 'enclosure', item.children, false);
    config.trustedSafariDownload = manifest.platform === 'macos' && manifest.notarized === true
      && typeof manifest.build === 'string' && version !== null && version !== undefined
      && DomUtils.textContent(version) === manifest.build
      && enclosure?.attribs.url?.split('/').pop() === manifest.file;
  } catch { /* No published attestation yet: keep the explicit test-install flow. */ }
  return config;
}
