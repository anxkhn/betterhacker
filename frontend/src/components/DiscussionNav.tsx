import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';

interface DiscussionNavProps {
  styles: Record<string, string>;
  href?: string;
  onOpen?: () => void;
}

export default function DiscussionNav({ styles, href, onOpen }: DiscussionNavProps) {
  return (
    <div className={styles.topBar}>
      <Link href="/" className={styles.backLink}>
        <span aria-hidden="true">←</span>
        <span>BACK TO FEED</span>
      </Link>
      {href && (
        <a href={href} target="_blank" rel="noopener noreferrer" className={styles.hnLink} onClick={onOpen}>
          VIEW ON HN <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}
