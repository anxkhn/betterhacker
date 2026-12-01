"use client";

import { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import styles from './KeyboardShortcutsDialog.module.css';

interface KeyboardShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS = [
  {
    title: 'Story navigation',
    items: [
      { keys: ['j', '↓'], desc: 'Next story' },
      { keys: ['k', '↑'], desc: 'Previous story' },
      { keys: ['o', 'Enter'], desc: 'Open selected article' },
      { keys: ['c'], desc: 'Open discussion thread' },
      { keys: ['p'], desc: 'Open screenshot preview' },
      { keys: ['Esc'], desc: 'Clear selection / close dialog' },
    ],
  },
  {
    title: 'Jump to feed',
    items: [
      { keys: ['g', 't'], desc: 'Top stories' },
      { keys: ['g', 'n'], desc: 'New stories' },
      { keys: ['g', 'b'], desc: 'Best stories' },
      { keys: ['g', 'a'], desc: 'Ask HN' },
      { keys: ['g', 's'], desc: 'Show HN' },
      { keys: ['g', 'j'], desc: 'Jobs' },
    ],
  },
  {
    title: 'Global',
    items: [
      { keys: ['/'], desc: 'Focus search' },
      { keys: ['?'], desc: 'Toggle this shortcuts guide' },
    ],
  },
] as const;

export default function KeyboardShortcutsDialog({
  open,
  onClose,
}: KeyboardShortcutsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="keyboard-shortcuts-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className={styles.inner}>
        <div className={styles.header}>
          <h2 id="keyboard-shortcuts-title" className={styles.title}>
            KEYBOARD SHORTCUTS
          </h2>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.groups}>
          {GROUPS.map((group) => (
            <section key={group.title} className={styles.group}>
              <h3 className={styles.groupTitle}>{group.title}</h3>
              <dl className={styles.list}>
                {group.items.map((item) => (
                  <div key={item.desc} className={styles.row}>
                    <dt className={styles.desc}>{item.desc}</dt>
                    <dd className={styles.keys}>
                      {item.keys.map((k, idx) => (
                        <span key={k} className={styles.keyWrap}>
                          {idx > 0 && (
                            <span className={styles.sep} aria-hidden="true">
                              {group.title === 'Jump to feed' ? 'then' : '/'}
                            </span>
                          )}
                          <kbd className={styles.kbd}>{k}</kbd>
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </dialog>
  );
}
