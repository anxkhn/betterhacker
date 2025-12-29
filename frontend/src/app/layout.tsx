import type { Metadata } from "next";
import "./globals.css";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import styles from "./layout.module.css";

export const metadata: Metadata = {
  title: "BetterHacker | Neo-Brutalist Tech News",
  description: "A stunning, dark-mode optimized Hacker News frontend.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col">
          <Header />
            <main className={styles.main}>
              {children}
            </main>
          <Footer />
      </body>
    </html>
  );
}
