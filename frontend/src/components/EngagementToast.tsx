"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Bookmark, Star, X } from "lucide-react";
import {
  clarityEvent,
  clarityTag,
  clarityUpgrade,
  initClarity,
} from "@/lib/clarity";
import { syncSettingsToClarity } from "@/lib/settings";
import styles from "./EngagementToast.module.css";

const BOOKMARK_STORAGE_KEY = "betterhacker:cta-bookmark";
const GITHUB_STORAGE_KEY = "betterhacker:cta-github";
const SESSION_SHOWN_KEY = "betterhacker:cta-session-shown";
const STORAGE_PROBE_KEY = "betterhacker:cta-probe";
const GITHUB_REPO_URL = "https://github.com/anxkhn/betterhacker";

const MIN_DWELL_MS = 45_000;
const MIN_DESKTOP_STORIES = 60;
const FEED_ROUTES = new Set(["", "/new", "/best", "/ask", "/show", "/jobs"]);

type CtaStep = "bookmark" | "github" | null;
type Platform = "mac" | "mobile" | "other";

function randomBetween(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min + 1));
}

function isStorageWritable(): boolean {
  try {
    window.localStorage.setItem(STORAGE_PROBE_KEY, "1");
    const ok = window.localStorage.getItem(STORAGE_PROBE_KEY) === "1";
    window.localStorage.removeItem(STORAGE_PROBE_KEY);
    return ok;
  } catch {
    return false;
  }
}

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function writeDismissal(key: string, reason: string): void {
  try {
    window.localStorage.setItem(key, `dismissed:${reason}:${Date.now()}`);
  } catch {
    // Storage unavailable (private browsing or quota).
  }
}

function hasShownInSession(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_SHOWN_KEY) !== null;
  } catch {
    return false;
  }
}

function markShownInSession(step: Exclude<CtaStep, null>): void {
  try {
    window.sessionStorage.setItem(SESSION_SHOWN_KEY, `${step}:${Date.now()}`);
  } catch {
    // Session storage unavailable; in-memory ref still guards this tab.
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
  const pathname = usePathname();
  const isFeedRoute = FEED_ROUTES.has((pathname ?? "").replace(/\/$/, ""));

  const [activeStep, setActiveStep] = useState<CtaStep>(null);
  const [platform, setPlatform] = useState<Platform>("other");

  const activeStepRef = useRef<CtaStep>(null);
  const sessionShownRef = useRef(false);

  useEffect(() => {
    initClarity();

    const isMobileLayout = window.matchMedia("(max-width: 768px)").matches;
    clarityTag("device_layout", isMobileLayout ? "mobile" : "desktop");
    syncSettingsToClarity();

    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only platform detection after hydration
    setPlatform(detectPlatform());

    if (!isFeedRoute) {
      if (activeStepRef.current !== null) {
        activeStepRef.current = null;
        setActiveStep(null);
      }
      return;
    }

    if (!isStorageWritable()) return;

    if (sessionShownRef.current || hasShownInSession()) {
      sessionShownRef.current = true;
      return;
    }

    const bookmarkDone = readFlag(BOOKMARK_STORAGE_KEY);
    const githubDone = readFlag(GITHUB_STORAGE_KEY);
    if (bookmarkDone && githubDone) return;

    const eligibleStep: Exclude<CtaStep, null> = !bookmarkDone
      ? "bookmark"
      : "github";

    const threshold = isMobileLayout
      ? eligibleStep === "bookmark"
        ? randomBetween(6500, 8200)
        : randomBetween(7800, 9600)
      : eligibleStep === "bookmark"
        ? randomBetween(5000, 6500)
        : randomBetween(6000, 7800);

    const dwellStart = Date.now();

    const handleScroll = () => {
      if (activeStepRef.current !== null || sessionShownRef.current) return;
      if (Date.now() - dwellStart < MIN_DWELL_MS) return;
      if (window.scrollY < threshold) return;
      if (document.querySelector("dialog[open]") !== null) return;

      if (!isMobileLayout) {
        const storyCount = document.querySelectorAll("ol > li").length;
        if (storyCount < MIN_DESKTOP_STORIES) return;
      }

      const storageKey =
        eligibleStep === "bookmark"
          ? BOOKMARK_STORAGE_KEY
          : GITHUB_STORAGE_KEY;
      if (readFlag(storageKey) || hasShownInSession()) {
        sessionShownRef.current = true;
        window.removeEventListener("scroll", handleScroll);
        return;
      }

      sessionShownRef.current = true;
      markShownInSession(eligibleStep);
      activeStepRef.current = eligibleStep;
      setActiveStep(eligibleStep);
      window.removeEventListener("scroll", handleScroll);

      clarityEvent(
        eligibleStep === "bookmark"
          ? "cta_bookmark_shown"
          : "cta_github_star_shown"
      );
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, [isFeedRoute]);

  useEffect(() => {
    if (activeStep === null) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("dialog[open]") !== null) return;
      if (activeStep === "bookmark") {
        writeDismissal(BOOKMARK_STORAGE_KEY, "escape");
        activeStepRef.current = null;
        setActiveStep(null);
        clarityEvent("cta_bookmark_dismiss");
      } else {
        writeDismissal(GITHUB_STORAGE_KEY, "escape");
        activeStepRef.current = null;
        setActiveStep(null);
        clarityEvent("cta_github_star_dismiss");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeStep]);

  const dismissBookmark = (reason: "ack" | "close") => {
    writeDismissal(BOOKMARK_STORAGE_KEY, reason);
    activeStepRef.current = null;
    setActiveStep(null);
    clarityEvent(reason === "ack" ? "cta_bookmark_ack" : "cta_bookmark_dismiss");
  };

  const dismissGithub = (clickedStar: boolean) => {
    writeDismissal(GITHUB_STORAGE_KEY, clickedStar ? "click" : "close");
    activeStepRef.current = null;
    setActiveStep(null);

    if (clickedStar) {
      clarityEvent("cta_github_star_click");
      clarityUpgrade("github_star_cta_click");
    } else {
      clarityEvent("cta_github_star_dismiss");
    }
  };

  if (!isFeedRoute || activeStep === null) return null;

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
            onClick={() => dismissBookmark("close")}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.ackBtn}
            onClick={() => dismissBookmark("ack")}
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
