import type { Metadata, Viewport } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'Doompile — Save it. Forget it.',
  description: 'Просто место для заметок. Web, iOS и macOS.',
  icons: { icon: '/icon.svg', apple: '/brand/app-192.png' },
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'Doompile', statusBarStyle: 'default' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: [{ media: '(prefers-color-scheme: light)', color: '#f7f5f2' }, { media: '(prefers-color-scheme: dark)', color: '#161617' }] };
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ru"><body>{children}</body></html>;
}
