import type { Metadata } from 'next';
import { publishedSearchInstallConfig } from '../../lib/server/search-install';
import { normalizeSearchProvider, searchProviders } from '../../lib/default-search';
import SearchSetup from './setup';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'GigaChat в адресной строке — Doompile',
  description: 'Подключите GigaChat как поиск в Safari, Chrome, Яндекс Браузере или Firefox.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function DefaultSearchDemo({ searchParams }: { searchParams: Promise<{ engine?: string }> }) {
  const provider = normalizeSearchProvider((await searchParams).engine);
  const name = searchProviders.find(item => item.id === provider)!.name;
  return <>
    <link rel="search" type="application/opensearchdescription+xml" title={name} href={`/giga_defaultsearch_demo/opensearch.xml?engine=${provider}`} />
    <SearchSetup config={await publishedSearchInstallConfig()} provider={provider} />
  </>;
}
