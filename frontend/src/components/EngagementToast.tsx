"use client";

import { useEffect, useRef, useState } from "react";
import { Bookmark, Star, X } from "lucide-react";
import {
  clarityEvent,
  clarityTag,
  clarityUpgrade,
  initClarity,
} from "@/lib/clarity";
import styles from "./EngagementToast.module.css";

const BOOKMARK_STORAGE_KEY = "betterhacker:cta-bookmark";
const GITHUB_STORAGE_KEY = "betterhacker:cta-github";
const VIEW_STORAGE_KEY = "betterhacker:mobile-view";
const GITHUB_REPO_URL = "https://github.com/anxkhn/betterhacker";

type CtaStep = "bookmark" | "github" | null;
type Platform = "mac" | "mobile" | "other";

function randomBetween(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min + 1));
}

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage unavailable (private browsing or quota).
  }
}

function detectPlatform(): Platform {
  const isTouch =
    window.matchMedia("(pointer: coarse)").matches ||
    navigator.maxTouchPoints > 0;
  if (isTouch) return "mobile";
  const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
  return isMac ? "mac" : "other";
}

export default function EngagementToast() {
  const [activeStep, setActiveStep] = useState<CtaStep>(null);
  const [platform, setPlatform] = useState<Platform>("other");

  const activeStepRef = useRef<CtaStep>(null);
  const bookmarkDoneRef = useRef(false);
  const githubDoneRef = useRef(false);
  const bookmarkThresholdRef = useRef(Infinity);
  const githubThresholdRef = useRef(Infinity);

  useEffect(() => {
    initClarity();

    const isMobileLayout = window.matchMedia("(max-width: 768px)").matches;
    clarityTag("device_layout", isMobileLayout ? "mobile" : "desktop");

    let initialMobileView = "previews";
    try {
      if (window.localStorage.getItem(VIEW_STORAGE_KEY) === "compact") {
        initialMobileView = "compact";
      }
    } catch {
      // Ignore storage access errors.
    }
    clarityTag("mobile_view", initialMobileView);

    const detected = detectPlatform();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only platform detection after hydration
    setPlatform(detected);

    const bookmarkAlreadyDone = readFlag(BOOKMARK_STORAGE_KEY);
    const githubAlreadyDone = readFlag(GITHUB_STORAGE_KEY);
    bookmarkDoneRef.current = bookmarkAlreadyDone;
    githubDoneRef.current = githubAlreadyDone;

    if (bookmarkAlreadyDone && githubAlreadyDone) return;

    if (!bookmarkAlreadyDone) {
      bookmarkThresholdRef.current = randomBetween(1100, 1700);
    } else if (!githubAlreadyDone) {
      githubThresholdRef.current = randomBetween(2800, 3600);
    }

    const handleScroll = () => {
      if (activeStepRef.current !== null) return;
      const y = window.scrollY;

      if (!bookmarkDoneRef.current && y >= bookmarkThresholdRef.current) {
        activeStepRef.current = "bookmark";
        setActiveStep("bookmark");
        clarityEvent("cta_bookmark_shown");
        return;
      }

      if (
        bookmarkDoneRef.current &&
        !githubDoneRef.current &&
        y >= githubThresholdRef.current
      ) {
        activeStepRef.current = "github";
        setActiveStep("github");
        clarityEvent("cta_github_star_shown");
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  const dismissBookmark = (eventName: "cta_bookmark_ack" | "cta_bookmark_dismiss") => {
    writeFlag(BOOKMARK_STORAGE_KEY);
    bookmarkDoneRef.current = true;
    activeStepRef.current = null;
    setActiveStep(null);
    clarityEvent(eventName);

    if (!githubDoneRef.current) {
      githubThresholdRef.current = window.scrollY + randomBetween(1800, 2600);
    }
  };

  const dismissGithub = (clickedStar: boolean) => {
    writeFlag(GITHUB_STORAGE_KEY);
    githubDoneRef.current = true;
    activeStepRef.current = null;
    setActiveStep(null);

    if (clickedStar) {
      clarityEvent("cta_github_star_click");
      clarityUpgrade("github_star_cta_click");
    } else {
      clarityEvent("cta_github_star_dismiss");
    }
  };

  if (activeStep === null) return null;

  if (activeStep === "bookmark") {
    return (
      <aside
        className={styles.toast}
        role="region"
        aria-label="Bookmark BetterHacker"
      >
        <div className={styles.row}>
          <Bookmark size={16} className={styles.icon} aria-hidden="true" />
          <p className={styles.copy}>
            {platform === "mobile" ? (
              <>Add to Home Screen to keep BetterHacker a tap away.</>
            ) : platform === "mac" ? (
              <>
                Press <kbd className={styles.kbd}>⌘D</kbd> to bookmark
                BetterHacker.
              </>
            ) : (
              <>
                Press <kbd className={styles.kbd}>Ctrl+D</kbd> to bookmark
                BetterHacker.
              </>
            )}
          </p>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Dismiss bookmark reminder"
            onClick={() => dismissBookmark("cta_bookmark_dismiss")}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.ackBtn}
            onClick={() => dismissBookmark("cta_bookmark_ack")}
          >
            Got it
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={styles.toast}
      role="region"
      aria-label="Star BetterHacker on GitHub"
    >
      <div className={styles.row}>
        <Star size={16} className={styles.icon} aria-hidden="true" />
        <p className={styles.copy}>
          Enjoying the previews? Star BetterHacker on GitHub.
        </p>
        <button
          type="button"
          className={styles.closeBtn}
          aria-label="Dismiss GitHub star prompt"
          onClick={() => dismissGithub(false)}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.actions}>
        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.starLink}
          onClick={() => dismissGithub(true)}
        >
          <Star size={14} aria-hidden="true" />
          <span>Star on GitHub</span>
        </a>
      </div>
    </aside>
  );
}
