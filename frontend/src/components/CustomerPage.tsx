import { ArrowLeft, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export function CustomerPage({
  title,
  description,
  icon: Icon,
  back = { to: '/account', label: 'Moje konto' },
  children,
}: {
  title: string;
  description?: string;
  icon: LucideIcon;
  back?: { to: string; label: string };
  children: ReactNode;
}) {
  return (
    <section className="customer-page">
      <Link className="customer-back" to={back.to}>
        <ArrowLeft size={16} aria-hidden="true" />
        {back.label}
      </Link>
      <header className="customer-banner">
        <div>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        <span className="customer-banner-icon" aria-hidden="true">
          <Icon size={27} />
        </span>
      </header>
      {children}
    </section>
  );
}

export function CustomerEmpty({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div className="customer-empty">
      <span className="account-icon">
        <Icon size={21} aria-hidden="true" />
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function CustomerStatus({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'positive' | 'pending' | 'problem';
}) {
  return <span className={`status-badge customer-status customer-status-${tone}`}>{children}</span>;
}
