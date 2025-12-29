import Link from 'next/link';
import styles from './Footer.module.css';

export default function Footer() {
  const links = ['Guidelines', 'FAQ', 'Lists', 'API', 'Security', 'Legal', 'Apply to YC', 'Contact'];

  return (
    <footer className={styles.footer}>
      <div className={styles.container}>
        <div className={styles.links}>
          {links.map((link) => (
            <Link key={link} href="#" className={styles.link}>
              {link}
            </Link>
          ))}
        </div>
        <div className={styles.searchBar}>
          <span className={styles.label}>Search:</span>
          <input type="text" className={styles.input} />
        </div>
      </div>
    </footer>
  );
}
