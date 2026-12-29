"use client";

import React, { Fragment, useMemo } from 'react';
import Link from 'next/link';
import styles from './HNHtml.module.css';

interface HNHtmlProps {
  html: string;
  className?: string;
}

const URL_RE = /(https?:\/\/[^\s<>"']+)/g;

function rewriteHnUrl(rawHref: string): { internal: string } | { external: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawHref);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'https:' &&
    parsed.protocol !== 'mailto:'
  ) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'news.ycombinator.com' || host === 'www.news.ycombinator.com') {
    const path = parsed.pathname.replace(/\/$/, '');
    if (path === '/item') {
      const id = parsed.searchParams.get('id');
      if (id && /^\d+$/.test(id)) {
        return { internal: `/item?id=${id}` };
      }
    }
    if (path === '/user') {
      const id = parsed.searchParams.get('id');
      if (id) {
        return { internal: `/user?id=${encodeURIComponent(id)}` };
      }
    }
    if (path === '/from') {
      const site = parsed.searchParams.get('site');
      if (site) {
        return { internal: `/from?site=${encodeURIComponent(site)}` };
      }
    }
    if (path === '/newest') return { internal: '/new' };
    if (path === '/best') return { internal: '/best' };
    if (path === '/ask') return { internal: '/ask' };
    if (path === '/show') return { internal: '/show' };
    if (path === '/jobs') return { internal: '/jobs' };
  }

  return { external: parsed.href };
}

function renderLink(
  rawHref: string,
  children: React.ReactNode,
  key: string
): React.ReactNode {
  const target = rewriteHnUrl(rawHref);
  if (!target) return <Fragment key={key}>{children}</Fragment>;
  if ('internal' in target) {
    return (
      <Link key={key} href={target.internal} prefetch={false} className={styles.link}>
        {children}
      </Link>
    );
  }
  return (
    <a
      key={key}
      href={target.external}
      target="_blank"
      rel="noopener noreferrer"
      className={styles.link}
    >
      {children}
    </a>
  );
}

function linkifyText(text: string, keyPrefix: string): React.ReactNode {
  if (!text.includes('http://') && !text.includes('https://')) {
    return text;
  }
  const parts = text.split(URL_RE);
  if (parts.length === 1) return text;
  const occurrences = new Map<string, number>();
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      // Trim common trailing punctuation from bare URLs
      const match = part.match(/^(.*?)([.,;:!?)}\]]*)$/);
      const url = match?.[1] || part;
      const trailing = match?.[2] || '';
      const occurrence = occurrences.get(url) ?? 0;
      occurrences.set(url, occurrence + 1);
      const key = `${keyPrefix}-${url}-${occurrence}`;
      return (
        <Fragment key={key}>
          {renderLink(url, url, key)}
          {trailing}
        </Fragment>
      );
    }
    return part;
  });
}

function convertNode(
  node: Node,
  key: string,
  insideAnchor: boolean,
  insidePre: boolean
): React.ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    if (!text) return null;
    if (insideAnchor || insidePre) return text;
    return linkifyText(text, key);
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object') {
    return null;
  }

  const nextInsideAnchor = insideAnchor || tag === 'a';
  const nextInsidePre = insidePre || tag === 'pre' || tag === 'code';
  const children = Array.from(el.childNodes).map((child, idx) =>
    convertNode(child, `${key}-${idx}`, nextInsideAnchor, nextInsidePre)
  );

  switch (tag) {
    case 'p':
      return <p key={key}>{children}</p>;
    case 'a': {
      const href = el.getAttribute('href') ?? '';
      return renderLink(href, children.length ? children : href, key);
    }
    case 'i':
    case 'em':
      return <em key={key}>{children}</em>;
    case 'b':
    case 'strong':
      return <strong key={key}>{children}</strong>;
    case 'code':
      return <code key={key}>{children}</code>;
    case 'pre':
      return <pre key={key}>{children}</pre>;
    case 'br':
      return <br key={key} />;
    case 'ul':
      return <ul key={key}>{children}</ul>;
    case 'ol':
      return <ol key={key}>{children}</ol>;
    case 'li':
      return <li key={key}>{children}</li>;
    case 'blockquote':
      return <blockquote key={key}>{children}</blockquote>;
    default:
      return <Fragment key={key}>{children}</Fragment>;
  }
}

export default function HNHtml({ html, className }: HNHtmlProps) {
  const content = useMemo(() => {
    if (!html || typeof DOMParser === 'undefined') return null;
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    return Array.from(doc.body.childNodes).map((node, idx) =>
      convertNode(node, `hn-${idx}`, false, false)
    );
  }, [html]);

  if (!content) return null;

  return (
    <div className={className ? `${styles.prose} ${className}` : styles.prose}>
      {content}
    </div>
  );
}
