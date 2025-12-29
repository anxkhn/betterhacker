import Link from 'next/link';
import { Terminal, Search } from 'lucide-react';
import styles from './Header.module.css';

export default function Header() {
  return (
    <header className={styles.header}>
      <div className={styles.container}>
        <Link href="/" className={styles.logoLink}>
          <div className={styles.logoIcon}>
            <span style={{ fontWeight: 'bold', color: 'black', fontSize: '1.25rem' }}>Y</span>
          </div>
          <div className={styles.logoText}>
            <span className={styles.title}>
              Hacker_News
            </span>
            <span className={styles.subtitle}>
              v.2025.1.0 // EST
            </span>
          </div>
        </Link>

        <nav className={styles.nav}>
          {['new', 'past', 'comments', 'ask', 'show', 'jobs', 'submit'].map((item) => (
            <Link 
              key={item} 
              href={`/${item}`}
              className={styles.navLink}
            >
              {item}
            </Link>
          ))}
        </nav>

        <div className={styles.actions}>
            <div className={styles.search}>
                <Search size={14} color="#888" />
                <input 
                    type="text" 
                    placeholder="Search..." 
                    className={styles.searchInput}
                />
            </div>
            <button className={styles.loginBtn}>
                <Terminal size={14} />
                <span>Login</span>
            </button>
        </div>
      </div>
    </header>
  );
}
