"use client";

import { useEffect, useState } from "react";
import styles from "./page.module.css";
import { getTopStories, HNItem } from "@/hn-api";
import StoryList from "@/components/StoryList";

export default function Home() {
  const [items, setItems] = useState<HNItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getTopStories(100).then((data) => {
      setItems(data);
      setLoading(false);
    });
  }, []);

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.loading}>Loading top stories...</div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <StoryList allItems={items} />
    </div>
  );
}
