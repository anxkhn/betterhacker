import Link from 'next/link';
import { Terminal, Search } from 'lucide-react';
import styles from './Header.module.css';
import { SITE_NAME } from '@/config';

const NAV = [
  { label: 'new', href: 'https://news.ycombinator.com/newest' },
  { label: 'past', href: 'https://news.ycombinator.com/front' },
  { label: 'comments', href: 'https://news.ycombinator.com/newcomments' },
  { label: 'ask', href: 'https://news.ycombinator.com/ask' },
  { label: 'show', href: 'https://news.ycombinator.com/show' },
  { label: 'jobs', href: 'https://news.ycombinator.com/jobs' },
  { label: 'submit', href: 'https://news.ycombinator.com/submit' },
];

export default function Header() {
  return (
    <header className={styles.header}>
      <div className={styles.container}>
        <Link href="/" className={styles.logoLink}>
          <div className={styles.logoIcon}>
            <span style={{ fontWeight: 'bold', color: 'black', fontSize: '1.25rem' }}>Y</span>
          </div>
          <div className={styles.logoText}>
            <h1 className={styles.title}>{SITE_NAME}</h1>
          </div>
        </Link>

        <nav className={styles.nav}>
          {NAV.map(({ label, href }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.navLink}
            >
              {label}
            </a>
          ))}
        </nav>

        <div className={styles.actions}>
            <form
                className={styles.search}
                action="https://hn.algolia.com/"
                method="get"
                target="_blank"
                rel="noopener noreferrer"
            >
                <Search size={14} color="#888" aria-hidden="true" />
                <input
                    type="search"
                    name="q"
                    aria-label="Search Hacker News"
                    placeholder="Search..."
                    className={styles.searchInput}
                />
            </form>
            <a
                className={styles.loginBtn}
                href="https://news.ycombinator.com/login"
                target="_blank"
                rel="noopener noreferrer"
            >
                <Terminal size={14} aria-hidden="true" />
                <span>Login</span>
            </a>
        </div>
      </div>
    </header>
  );
}
