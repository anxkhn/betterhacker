import styles from './Footer.module.css';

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
          action="https://hn.algolia.com/"
          method="get"
          target="_blank"
          rel="noopener noreferrer"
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
          >
            github
          </a>
        </div>
      </div>
    </footer>
  );
}
