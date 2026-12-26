'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { setToken } from '../lib/api';

export default function Nav({ org, plan, status }: { org?: string; plan?: string; status?: React.ReactNode }) {
  const path = usePathname() ?? '';
  const router = useRouter();
  const link = (href: string, label: string) => (
    <Link href={href} className={path.startsWith(href) ? 'nav-link active' : 'nav-link'} aria-current={path.startsWith(href) ? 'page' : undefined}>
      {label}
    </Link>
  );
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" aria-hidden="true" />
        AgentRoom
      </div>
      <nav aria-label="Main">
        {link('/office', 'Office')}
        {link('/console', 'Console')}
      </nav>
      <div className="topbar-right">
        {status}
        {org && <span className="muted small">{org}</span>}
        {plan && <span className="badge">{plan}</span>}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            setToken(null);
            router.replace('/login');
          }}
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
