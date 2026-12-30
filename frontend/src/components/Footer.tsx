"use client";

import styles from './Footer.module.css';
import { clarityEvent } from '@/lib/clarity';
import KeyboardShortcutsDialog from './KeyboardShortcutsDialog';
import { useGlobalKeyboardShortcuts } from '@/hooks/useFeedKeyboardNav';

const LINKS = [
  { label: 'Guidelines', href: 'https://news.ycombinator.com/newsguidelines.html' },
  { label: 'FAQ', href: 'https://news.ycombinator.com/newsfaq.html' },
  { label: 'Lists', href: 'https://news.ycombinator.com/lists' },
  { label: 'API', href: 'https://github.com/HackerNews/API' },
  { label: 'Security', href: 'https://news.ycombinator.com/security.html' },
  { label: 'Legal', href: 'https://www.ycombinator.com/legal/' },
  { label: 'Apply to YC', href: 'https://www.ycombinator.com/apply/' },
  { label: 'Contact', href: 'mailto:hn@ycombinator.com' },
];

export default function Footer() {
  const { helpOpen, setHelpOpen } = useGlobalKeyboardShortcuts();

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const q = String(formData.get('q') ?? '').trim();
    clarityEvent('search_submit_footer');
    // Load the document again: Clarity must not run on the search page, see initClarity.
    window.location.assign(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/search/?q=${encodeURIComponent(q)}`);
  };

  return (
    <footer className={styles.footer}>
      <div className={styles.container}>
        <div className={styles.links}>
          {LINKS.map(({ label, href }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.link}
            >
              {label}
            </a>
          ))}
        </div>
        <form
          className={styles.searchBar}
          role="search"
          data-clarity-mask="true"
          onSubmit={handleSearch}
        >
          <label className={styles.label} htmlFor="footer-search">Search:</label>
          <input
            id="footer-search"
            name="q"
            type="search"
            enterKeyHint="search"
            className={styles.input}
          />
        </form>
        <div className={styles.links}>
          <a
            href="https://labs.anaskhan.me"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.link}
            onClick={() => clarityEvent('footer_labs_click')}
          >
            labs.anaskhan.me
          </a>
          <a
            href="https://anaskhan.me"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.link}
          >
            anaskhan.me
          </a>
          <a
            href="https://github.com/anxkhn/betterhacker"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.link}
            onClick={() => clarityEvent('footer_github_click')}
          >
            github
          </a>
          <button
            type="button"
            className={styles.link}
            onClick={() => {
              clarityEvent('keyboard_help_open');
              setHelpOpen(true);
            }}
          >
            shortcuts (?)
          </button>
        </div>
      </div>
      <KeyboardShortcutsDialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
      />
    </footer>
  );
}
