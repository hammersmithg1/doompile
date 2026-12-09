import type { Metadata } from 'next';
import SearchGateway from './search-gateway';

export const metadata: Metadata = {
  title: 'Открыть поиск — Doompile',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function SearchPage() { return <SearchGateway />; }
