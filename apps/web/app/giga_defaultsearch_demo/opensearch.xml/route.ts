import { normalizeSearchProvider, providerSearchTemplate, searchProviders } from '../../../lib/default-search';

export function GET(request: Request) {
  const provider = normalizeSearchProvider(new URL(request.url).searchParams.get('engine'));
  const name = searchProviders.find(item => item.id === provider)!.name;
  const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>${escape(name)}</ShortName>
  <Description>Поиск в ${escape(name)} из адресной строки браузера.</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Image width="32" height="32" type="image/png">https://doompile.space/brand/app-32.png</Image>
  <Url type="text/html" method="get" template="${escape(providerSearchTemplate(provider, '{searchTerms}'))}"/>
</OpenSearchDescription>`;
  return new Response(xml, { headers: { 'Content-Type': 'application/opensearchdescription+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
}
