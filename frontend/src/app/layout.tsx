import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Google_Sans_Flex } from "next/font/google";
import "./globals.css";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import EngagementToast from "@/components/EngagementToast";
import FaviconSync from "@/components/FaviconSync";
import ThemeSync from "@/components/ThemeSync";
import styles from "./layout.module.css";
import { R2_BUCKET_URL, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/config";
import { ACTIVE_FAVICON_HREF, MANIFEST_HREF } from "@/lib/favicon";

const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  display: "swap",
  variable: "--font-mono",
});

const sans = Google_Sans_Flex({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sans",
});

const SITE_TITLE = SITE_NAME;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: [
    "Hacker News",
    "HN reader",
    "Hacker News previews",
    "tech news",
    "screenshot previews",
    "Hacker News client",
    "dark mode",
  ],
  authors: [{ name: "anxkhn", url: "https://github.com/anxkhn" }],
  creator: "anxkhn",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    locale: "en_US",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: SITE_TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/og.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large" },
  },
  category: "technology",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#050505" },
    { media: "(prefers-color-scheme: light)", color: "#f6f6ef" },
  ],
  colorScheme: "dark light",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

const previewOrigin = (() => {
  try {
    const parsed = new URL(R2_BUCKET_URL);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
})();

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: SITE_NAME,
  url: SITE_URL,
  description: SITE_DESCRIPTION,
  inLanguage: "en",
  publisher: { "@type": "Person", name: "anxkhn", url: "https://github.com/anxkhn" },
};

const THEME_INIT_SCRIPT = `(function(){try{var raw=localStorage.getItem('betterhacker:settings');var s=raw?JSON.parse(raw):{};var t=s&&s.theme==='light'?'light':s&&s.theme==='system'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):'dark';var f=s&&(s.fontSize==='sm'||s.fontSize==='lg')?s.fontSize:'md';var r=document.documentElement;r.dataset.theme=t;r.dataset.fontSize=f;r.style.colorScheme=t;}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${mono.variable} ${sans.variable}`}
      suppressHydrationWarning
    >
      <head>
        <link rel="icon" type="image/svg+xml" sizes="any" href={ACTIVE_FAVICON_HREF} />
        <link rel="manifest" href={MANIFEST_HREF} />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <link rel="preconnect" href="https://hacker-news.firebaseio.com" />
        <link rel="preconnect" href="https://hn.algolia.com" />
        {previewOrigin && <link rel="preconnect" href={previewOrigin} />}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
        />
      </head>
      <body>
        <ThemeSync />
        <FaviconSync />
        <a href="#main" className={styles.skipLink}>
          Skip to content
        </a>
        <Header />
        <main id="main" className={styles.main}>
          {children}
        </main>
        <Footer />
        <EngagementToast />
      </body>
    </html>
  );
}
