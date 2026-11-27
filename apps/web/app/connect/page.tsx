import dynamic from 'next/dynamic';
import Connect from '../../components/connect';
export const metadata = { title: 'Подключить приложение — Doompile' };
export default async function Page({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
 return <Connect code={(await searchParams).code || ''} />;
}
