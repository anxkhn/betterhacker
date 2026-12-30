"use client";

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import styles from './page.module.css';
import {
  FeedDensity,
  FontSize,
  MobileViewMode,
  PREVIEW_DIMENSIONS,
  PREVIEW_SIZE_ORDER,
  ThemeMode,
  isDefaultSettings,
  resetSettings,
  syncSettingsToClarity,
  updateSetting,
  useSettings,
} from '@/lib/settings';
import { clarityEvent, initClarity } from '@/lib/clarity';
import {
  addMutedKeyword,
  clearHiddenStories,
  muteDomain,
  removeMutedKeyword,
  unmuteDomain,
  useFilters,
} from '@/lib/filters';

const MAX_STAGE_WIDTH = PREVIEW_DIMENSIONS.xl.width;
const MAX_STAGE_HEIGHT = PREVIEW_DIMENSIONS.xl.height;

const MOBILE_VIEW_OPTIONS: readonly { value: MobileViewMode; label: string }[] = [
  { value: 'previews', label: 'Cards' },
  { value: 'compact', label: 'Compact' },
  { value: 'none', label: 'Off' },
];

const DENSITY_OPTIONS: readonly { value: FeedDensity; label: string }[] = [
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'compact', label: 'Compact' },
];

const THEME_OPTIONS: readonly { value: ThemeMode; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'system', label: 'System' },
];

const FONT_SIZE_OPTIONS: readonly { value: FontSize; label: string }[] = [
  { value: 'sm', label: 'Small' },
  { value: 'md', label: 'Default' },
  { value: 'lg', label: 'Large' },
];

interface ToggleSwitchProps {
  id: string;
  labelId: string;
  checked: boolean;
  onToggle: () => void;
}

function ToggleSwitch({ id, labelId, checked, onToggle }: ToggleSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelId}
      className={styles.switchBtn}
      data-checked={checked ? 'true' : 'false'}
      onClick={onToggle}
    >
      <span className={styles.switchTrack} aria-hidden="true">
        <span className={styles.switchThumb} />
      </span>
    </button>
  );
}

export default function SettingsView() {
  const settings = useSettings();
  const filters = useFilters();
  const stageViewportRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState<number>(MAX_STAGE_WIDTH);
  const [domainInput, setDomainInput] = useState('');
  const [keywordInput, setKeywordInput] = useState('');

  useEffect(() => {
    initClarity();
    syncSettingsToClarity();
    clarityEvent('settings_page_view');
  }, []);

  useEffect(() => {
    const el = stageViewportRef.current;
    if (!el) return;

    const updateWidth = (width: number) => {
      if (width > 0) {
        setStageWidth(width);
      }
    };

    updateWidth(el.clientWidth);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, []);

  const dims = PREVIEW_DIMENSIONS[settings.previewSize];
  const scale = Math.min(1, stageWidth / MAX_STAGE_WIDTH);
  const isScaled = scale < 0.999;
  const scaledPercent = Math.round(scale * 100);
  const isDefault = isDefaultSettings(settings);

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.topBar}>
        <Link
          href="/"
          className={styles.backLink}
          onClick={() => clarityEvent('settings_back_to_feed')}
        >
          <span aria-hidden="true">←</span>
          <span>BACK TO FEED</span>
        </Link>
        <button
          type="button"
          className={styles.resetBtn}
          disabled={isDefault}
          onClick={() => resetSettings()}
        >
          RESET DEFAULTS
        </button>
      </div>

      <header className={styles.header}>
        <h1 className={styles.heading}>SETTINGS</h1>
        <p className={styles.subtitle}>
          Stored locally in this browser. Changes apply immediately.
        </p>
      </header>

      <section className={styles.section} aria-labelledby="section-hover-preview">
        <div className={styles.sectionHeader}>
          <h2 id="section-hover-preview" className={styles.sectionTitle}>
            Desktop hover preview
          </h2>
        </div>

        <div className={styles.previewControls}>
          <div
            className={styles.sizeGrid}
            role="radiogroup"
            aria-label="Desktop hover preview size"
          >
            {PREVIEW_SIZE_ORDER.map((sizeKey) => {
              const option = PREVIEW_DIMENSIONS[sizeKey];
              const active = settings.previewSize === sizeKey;
              return (
                <button
                  key={sizeKey}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={styles.sizeBtn}
                  data-active={active ? 'true' : undefined}
                  onClick={() => updateSetting('previewSize', sizeKey)}
                >
                  <span className={styles.sizeCode}>{option.code}</span>
                  <span className={styles.sizeDims}>
                    {option.width}×{option.height}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className={styles.stageWrap}>
          <div className={styles.stageHeader}>
            <span className={styles.stageMetaLeft}>LIVE PREVIEW · 16:9</span>
            <span className={styles.stageMetaRight}>
              {dims.width} × {dims.height} PX
              {isScaled ? ` · SCALED ${scaledPercent}%` : ''}
            </span>
          </div>

          <div className={styles.stageCanvas}>
            <div ref={stageViewportRef} className={styles.stageViewport}>
              <div
                className={styles.stageScaler}
                style={{
                  width: Math.round(MAX_STAGE_WIDTH * scale),
                  height: Math.round(MAX_STAGE_HEIGHT * scale),
                }}
              >
                <div
                  className={styles.stageInner}
                  style={{
                    width: MAX_STAGE_WIDTH,
                    height: MAX_STAGE_HEIGHT,
                    transform: isScaled ? `scale(${scale})` : undefined,
                  }}
                >
                  <div className={styles.ghostFootprint} aria-hidden="true">
                    <span className={styles.ghostStamp}>
                      {MAX_STAGE_WIDTH}×{MAX_STAGE_HEIGHT}
                    </span>
                  </div>

                  <div
                    className={styles.previewBox}
                    data-disabled={!settings.hoverPreviews ? 'true' : undefined}
                    style={{
                      width: dims.width,
                      height: dims.height,
                    }}
                  >
                    <div
                      className={styles.mockup}
                      aria-hidden="true"
                      style={{
                        width: MAX_STAGE_WIDTH,
                        height: MAX_STAGE_HEIGHT,
                        transform: `scale(${(dims.width - 2) / MAX_STAGE_WIDTH})`,
                      }}
                    >
                      <div className={styles.mockupBrowser}>
                        <span className={styles.mockupDots}>
                          <span />
                          <span />
                          <span />
                        </span>
                        <span className={styles.mockupUrl}>
                          systems.example.dev/notes/zero-copy-io
                        </span>
                      </div>
                      <div className={styles.mockupAccent} />
                      <div className={styles.mockupBody}>
                        <div className={styles.mockupKicker}>
                          ENGINEERING · 6 MIN READ
                        </div>
                        <div className={styles.mockupHeadline}>
                          Zero-copy ring buffers for predictable tail latency
                        </div>
                        <div className={styles.mockupContentRow}>
                          <div className={styles.mockupArticle}>
                            <p className={styles.mockupParagraph}>
                              When a service processes 100k messages per second,
                              per-request heap allocations dominate p99 latency
                              more than network serialization.
                            </p>
                            <div className={styles.mockupCode}>
                              <code>ring.reserve(4096).write_all(frame)?;</code>
                              <code>ring.commit_batch();</code>
                            </div>
                          </div>
                          <div className={styles.mockupMedia}>
                            <div className={styles.mockupChartLabel}>
                              P99 LATENCY (MS)
                            </div>
                            <div className={styles.mockupBars}>
                              <span style={{ height: '82%' }} />
                              <span style={{ height: '64%' }} />
                              <span style={{ height: '41%' }} />
                              <span style={{ height: '24%' }} />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <span className={styles.mockupStamp} aria-hidden="true">
                      {dims.width}×{dims.height}
                    </span>

                    {!settings.hoverPreviews && (
                      <div className={styles.disabledOverlay}>
                        <span className={styles.disabledPill}>
                          HOVER PREVIEWS DISABLED
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <label
              id="label-hover-previews"
              htmlFor="switch-hover-previews"
              className={styles.rowLabel}
            >
              Desktop hover previews
            </label>
            <p className={styles.rowDesc}>
              Show a floating screenshot when hovering story links on desktop.
            </p>
          </div>
          <div className={styles.rowControl}>
            <ToggleSwitch
              id="switch-hover-previews"
              labelId="label-hover-previews"
              checked={settings.hoverPreviews}
              onToggle={() =>
                updateSetting('hoverPreviews', !settings.hoverPreviews)
              }
            />
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="section-feed-reading">
        <div className={styles.sectionHeader}>
          <h2 id="section-feed-reading" className={styles.sectionTitle}>
            Feed &amp; Reading
          </h2>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <span id="label-theme" className={styles.rowLabel}>
              Appearance
            </span>
            <p className={styles.rowDesc}>
              Switch between dark, light paper, or follow your system preference.
            </p>
          </div>
          <div className={styles.rowControl}>
            <div
              className={styles.segmented}
              role="radiogroup"
              aria-labelledby="label-theme"
            >
              {THEME_OPTIONS.map((opt) => {
                const active = settings.theme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={styles.segmentBtn}
                    data-active={active ? 'true' : undefined}
                    onClick={() => updateSetting('theme', opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <span id="label-font-size" className={styles.rowLabel}>
              Text size
            </span>
            <p className={styles.rowDesc}>
              Scale story headlines, metadata, and comments across the app.
            </p>
          </div>
          <div className={styles.rowControl}>
            <div
              className={styles.segmented}
              role="radiogroup"
              aria-labelledby="label-font-size"
            >
              {FONT_SIZE_OPTIONS.map((opt) => {
                const active = settings.fontSize === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={styles.segmentBtn}
                    data-active={active ? 'true' : undefined}
                    onClick={() => updateSetting('fontSize', opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <span id="label-mobile-view" className={styles.rowLabel}>
              Mobile previews
            </span>
            <p className={styles.rowDesc}>
              Choose how story previews appear on phones and narrow screens.
            </p>
          </div>
          <div className={styles.rowControl}>
            <div
              className={styles.segmented}
              role="radiogroup"
              aria-labelledby="label-mobile-view"
            >
              {MOBILE_VIEW_OPTIONS.map((opt) => {
                const active = settings.mobileView === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={styles.segmentBtn}
                    data-active={active ? 'true' : undefined}
                    onClick={() => updateSetting('mobileView', opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <span id="label-density" className={styles.rowLabel}>
              List density
            </span>
            <p className={styles.rowDesc}>
              Tighten vertical spacing to fit more stories on screen.
            </p>
          </div>
          <div className={styles.rowControl}>
            <div
              className={styles.segmented}
              role="radiogroup"
              aria-labelledby="label-density"
            >
              {DENSITY_OPTIONS.map((opt) => {
                const active = settings.density === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={styles.segmentBtn}
                    data-active={active ? 'true' : undefined}
                    onClick={() => updateSetting('density', opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <label
              id="label-open-new-tab"
              htmlFor="switch-open-new-tab"
              className={styles.rowLabel}
            >
              Open links in new tab
            </label>
            <p className={styles.rowDesc}>
              Open external story articles in a separate browser tab.
            </p>
          </div>
          <div className={styles.rowControl}>
            <ToggleSwitch
              id="switch-open-new-tab"
              labelId="label-open-new-tab"
              checked={settings.openInNewTab}
              onToggle={() =>
                updateSetting('openInNewTab', !settings.openInNewTab)
              }
            />
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <label
              id="label-dim-visited"
              htmlFor="switch-dim-visited"
              className={styles.rowLabel}
            >
              Dim visited stories
            </label>
            <p className={styles.rowDesc}>
              Tone down titles you have already opened to make unread links stand out.
            </p>
          </div>
          <div className={styles.rowControl}>
            <ToggleSwitch
              id="switch-dim-visited"
              labelId="label-dim-visited"
              checked={settings.dimVisited}
              onToggle={() => updateSetting('dimVisited', !settings.dimVisited)}
            />
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <label
              id="label-prefetch-previews"
              htmlFor="switch-prefetch-previews"
              className={styles.rowLabel}
            >
              Prefetch previews
            </label>
            <p className={styles.rowDesc}>
              Sequentially preload upcoming screenshots in the background.
            </p>
          </div>
          <div className={styles.rowControl}>
            <ToggleSwitch
              id="switch-prefetch-previews"
              labelId="label-prefetch-previews"
              checked={settings.prefetchPreviews}
              onToggle={() =>
                updateSetting('prefetchPreviews', !settings.prefetchPreviews)
              }
            />
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="section-content-filters">
        <div className={styles.sectionHeader}>
          <h2 id="section-content-filters" className={styles.sectionTitle}>
            Content filters
          </h2>
        </div>

        <div className={styles.filterBlock}>
          <div className={styles.rowText}>
            <label htmlFor="mute-domain-input" className={styles.rowLabel}>
              Muted domains
            </label>
            <p className={styles.rowDesc}>
              Hide stories from specific domains (for example, paywalled or noisy sites).
            </p>
          </div>
          <form
            className={styles.filterForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (muteDomain(domainInput)) {
                setDomainInput('');
              }
            }}
          >
            <input
              id="mute-domain-input"
              type="text"
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              placeholder="e.g. bloomberg.com"
              className={styles.filterField}
            />
            <button type="submit" className={styles.filterAddBtn}>
              MUTE
            </button>
          </form>
          {filters.mutedDomains.length > 0 && (
            <div className={styles.chipList} data-clarity-mask="true">
              {filters.mutedDomains.map((domain) => (
                <button
                  key={domain}
                  type="button"
                  className={styles.chip}
                  aria-label={`Unmute domain ${domain}`}
                  onClick={() => unmuteDomain(domain)}
                >
                  <span>{domain}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.filterBlock}>
          <div className={styles.rowText}>
            <label htmlFor="mute-keyword-input" className={styles.rowLabel}>
              Muted keywords
            </label>
            <p className={styles.rowDesc}>
              Hide stories whose titles contain any of these words or phrases.
            </p>
          </div>
          <form
            className={styles.filterForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (addMutedKeyword(keywordInput)) {
                setKeywordInput('');
              }
            }}
          >
            <input
              id="mute-keyword-input"
              type="text"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
              placeholder="e.g. crypto"
              className={styles.filterField}
            />
            <button type="submit" className={styles.filterAddBtn}>
              MUTE
            </button>
          </form>
          {filters.mutedKeywords.length > 0 && (
            <div className={styles.chipList} data-clarity-mask="true">
              {filters.mutedKeywords.map((kw) => (
                <button
                  key={kw}
                  type="button"
                  className={styles.chip}
                  aria-label={`Remove muted keyword ${kw}`}
                  onClick={() => removeMutedKeyword(kw)}
                >
                  <span>{kw}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.row}>
          <div className={styles.rowText}>
            <span className={styles.rowLabel}>Hidden stories</span>
            <p className={styles.rowDesc}>
              {filters.hiddenCount === 0
                ? 'No individually hidden stories.'
                : `${filters.hiddenCount} ${filters.hiddenCount === 1 ? 'story' : 'stories'} hidden from feeds.`}
            </p>
          </div>
          <div className={styles.rowControl}>
            <button
              type="button"
              className={styles.filterAddBtn}
              disabled={filters.hiddenCount === 0}
              onClick={() => clearHiddenStories()}
            >
              CLEAR HIDDEN
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
