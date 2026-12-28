// Unified Preview Workbench builders for unmake-ui v3.0 (by Pranav / @pranavk429).
// Renders the EXACT delivered component inside a sleek local dark-editorial workbench
// (with ?bare=1 clean stage mode for uncontaminated verify.mjs screenshots).
// Zero external CDN requests, strict XSS & CSS sanitization.
import { escapeHtml, safeJsonForScript, sanitizeCssValue } from './common.mjs';

/**
 * Safely sanitize a captured CSS background-image value.
 * Allows legitimate CSS gradients (linear/radial/conic/repeating) while
 * strictly rejecting URL loads, expressions, HTML/style breakouts and @imports.
 */
export function sanitizeCssBackgroundImage(raw) {
  if (typeof raw !== 'string') return '';
  const original = raw.trim();
  if (!original || original.toLowerCase() === 'none') return '';
  // Reject known dangerous constructs before any cleanup so partial payloads
  // can never be reconstructed by token stripping.
  if (
    /(?:javascript|vbscript)\s*:/i.test(original) ||
    /expression\s*\(/i.test(original) ||
    /url\s*\(/i.test(original) ||
    /@import\b/i.test(original) ||
    /<\s*\/?\s*style/i.test(original) ||
    /<\s*script/i.test(original) ||
    /(?:behavior|-moz-binding)\s*:/i.test(original) ||
    /(?:-webkit-)?image-set\s*\(/i.test(original) ||
    /cross-fade\s*\(/i.test(original) ||
    /paint\s*\(/i.test(original) ||
    /src\s*\(/i.test(original) ||
    /https?:/i.test(original) ||
    /\/\//.test(original)
  ) {
    return '';
  }
  let cleaned = sanitizeCssValue(original, '');
  if (!cleaned) return '';
  cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!cleaned) return '';
  // Only emit real gradient functions (never arbitrary CSS declarations).
  if (!/(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(cleaned)) return '';
  if (/[<>\\]/.test(cleaned)) return '';
  if (
    /(?:javascript|vbscript|expression\s*\(|url\s*\(|@import|behavior\s*:|-moz-binding|(?:-webkit-)?image-set\s*\(|cross-fade\s*\(|paint\s*\(|src\s*\()/i.test(
      cleaned,
    ) ||
    /https?:/i.test(cleaned) ||
    /\/\//.test(cleaned)
  ) {
    return '';
  }
  return cleaned;
}

export const WORKBENCH_CSS = `
:root {
  --uui-bg: #0a0c10;
  --uui-panel: #11151d;
  --uui-panel-2: #161b26;
  --uui-border: rgba(255, 255, 255, 0.08);
  --uui-border-strong: rgba(255, 255, 255, 0.16);
  --uui-text: #e2e8f0;
  --uui-muted: #94a3b8;
  --uui-accent: #38bdf8;
  --uui-font: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --uui-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: var(--uui-bg);
  color: var(--uui-text);
  font-family: var(--uui-font);
  -webkit-font-smoothing: antialiased;
}
#uui-root {
  width: 100%;
  height: 100%;
}
.uui-bare-stage,
.uui-stage {
  width: 100%;
  height: 100%;
  min-height: 100vh;
  display: grid;
  place-items: center;
  overflow: hidden;
  position: relative;
  background-repeat: no-repeat;
  background-size: cover;
  background-position: center;
}
.uui-wb {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 100vh;
  background: var(--uui-bg);
  color: var(--uui-text);
}
.uui-wb-header {
  height: 52px;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 16px;
  background: var(--uui-panel);
  border-bottom: 1px solid var(--uui-border);
}
.uui-wb-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.uui-wb-title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.uui-wb-badge {
  font-size: 11px;
  font-weight: 500;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.12);
  color: #7dd3fc;
  border: 1px solid rgba(56, 189, 248, 0.25);
  white-space: nowrap;
}
.uui-wb-verdict {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  white-space: nowrap;
}
.uui-wb-verdict--ready { background: rgba(16, 185, 129, 0.14); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.3); }
.uui-wb-verdict--warn { background: rgba(245, 158, 11, 0.14); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.3); }
.uui-wb-verdict--fail { background: rgba(244, 63, 94, 0.14); color: #fda4af; border: 1px solid rgba(244, 63, 94, 0.3); }
.uui-wb-verdict--neutral { background: rgba(148, 163, 184, 0.12); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.24); }
.uui-wb-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.uui-wb-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: var(--uui-bg);
  border: 1px solid var(--uui-border);
}
.uui-wb-seg button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--uui-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.uui-wb-seg button.is-active {
  background: var(--uui-panel-2);
  color: var(--uui-text);
}
.uui-wb-body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
}
@media (max-width: 900px) {
  .uui-wb-body {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(360px, 1fr) auto;
  }
}
.uui-wb-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.uui-wb-stage-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  overflow: auto;
  background-image: radial-gradient(rgba(255, 255, 255, 0.06) 1px, transparent 1px);
  background-size: 20px 20px;
}
.uui-wb-viewport {
  display: grid;
  place-items: center;
  padding: 28px;
  border-radius: 16px;
  border: 1px solid var(--uui-border);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  transition: width 180ms ease;
  max-width: 100%;
  overflow: auto;
  position: relative;
}
.uui-wb-viewport--desktop { min-width: min(720px, 100%); min-height: 360px; }
.uui-wb-viewport--mobile { width: 390px; min-height: 480px; }
.uui-wb-timeline {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  background: var(--uui-panel);
  border-top: 1px solid var(--uui-border);
}
.uui-wb-btn {
  appearance: none;
  border: 1px solid var(--uui-border-strong);
  background: var(--uui-panel-2);
  color: var(--uui-text);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.uui-wb-btn:hover { border-color: rgba(255, 255, 255, 0.28); }
.uui-wb-btn-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.uui-wb-scrubber {
  flex: 1 1 auto;
  accent-color: var(--uui-accent);
  cursor: pointer;
}
.uui-wb-time {
  font-family: var(--uui-mono);
  font-size: 12px;
  color: var(--uui-muted);
  min-width: 56px;
  text-align: right;
}
.uui-wb-sidebar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--uui-panel);
  border-left: 1px solid var(--uui-border);
}
.uui-wb-tabs {
  display: flex;
  border-bottom: 1px solid var(--uui-border);
  padding: 0 8px;
}
.uui-wb-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--uui-muted);
  font-size: 12px;
  font-weight: 600;
  padding: 12px 10px;
  border-bottom: 2px solid transparent;
  cursor: pointer;
}
.uui-wb-tab.is-active {
  color: var(--uui-text);
  border-bottom-color: var(--uui-accent);
}
.uui-wb-pane {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.uui-wb-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.uui-wb-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.uui-wb-label { color: var(--uui-text); font-weight: 500; }
.uui-wb-val { color: var(--uui-muted); font-family: var(--uui-mono); font-size: 11px; }
.uui-wb-input, .uui-wb-color-text {
  width: 100%;
  box-sizing: border-box;
  background: var(--uui-bg);
  color: var(--uui-text);
  border: 1px solid var(--uui-border-strong);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: var(--uui-font);
}
.uui-wb-color-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.uui-wb-color-swatch {
  width: 30px;
  height: 28px;
  border: 1px solid var(--uui-border-strong);
  border-radius: 6px;
  background: transparent;
  padding: 0;
  cursor: pointer;
}
.uui-wb-code {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--uui-bg);
  border: 1px solid var(--uui-border);
  font-family: var(--uui-mono);
  font-size: 11px;
  line-height: 1.5;
  overflow: auto;
  max-height: 460px;
  white-space: pre;
  color: #cbd5e1;
}
.uui-wb-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--uui-panel-2);
  border: 1px solid var(--uui-border);
  font-size: 12px;
  line-height: 1.45;
  color: var(--uui-muted);
}
.uui-wb-box h4 {
  margin: 0 0 6px 0;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--uui-text);
}
.uui-wb-box ul {
  margin: 0;
  padding-left: 16px;
}
.uui-wb-compare-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.uui-wb-compare-grid img {
  width: 100%;
  height: auto;
  border-radius: 6px;
  border: 1px solid var(--uui-border);
  display: block;
}
.uui-wb-compare-slider {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--uui-border);
  background: var(--uui-bg);
  user-select: none;
}
.uui-wb-compare-slider img {
  display: block;
  width: 100%;
  height: auto;
}
.uui-wb-compare-overlay {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.uui-wb-compare-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--uui-accent);
  pointer-events: none;
}
`;

export function normalizeWorkbenchProps(ir, allowedProps) {
  const allowed = allowedProps ? new Set(allowedProps) : null;
  const rawProps = Array.isArray(ir.props) ? ir.props : [];
  const controls = [];
  const seen = new Set();

  for (const item of rawProps) {
    if (!item) continue;
    if (typeof item === 'string') {
      if (allowed && !allowed.has(item)) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      controls.push({ name: item, type: 'string', defaultValue: '', description: '' });
      continue;
    }
    const name = String(item.name || '').trim();
    if (!name || item.type === 'callback') continue;
    if (allowed && !allowed.has(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    controls.push({
      name,
      type: ['string', 'number', 'boolean', 'color', 'string[]'].includes(item.type) ? item.type : 'string',
      defaultValue: item.defaultValue ?? '',
      min: typeof item.min === 'number' ? item.min : undefined,
      max: typeof item.max === 'number' ? item.max : undefined,
      step: typeof item.step === 'number' ? item.step : undefined,
      description: String(item.description || ''),
    });
  }
  return controls;
}

/**
 * Generates `preview-entry.tsx` for React targets.
 * Directly imports and mounts the EXACT delivered `<ComponentName>` + `<ComponentName>.css`.
 */
export function buildReactPreviewEntry({
  ir,
  componentName,
  strategyPath,
  deliveredCode,
  deliveredCss,
  workbenchProps,
  hasInitialVerificationReport = false,
}) {
  const safeBg = sanitizeCssValue(ir.domSlots?.background, '#0b1020');
  const safeBgImage = sanitizeCssBackgroundImage(
    ir.domSlots?.backgroundImage ?? ir.domSlots?.pageBackgroundImage,
  );
  const durationSec = Math.max(1, Math.min(20, Number(ir.kinematics?.durationS || 2) * (ir.kinematics?.loop ? 2 : 1.5)));
  const metaJson = JSON.stringify({
    name: componentName,
    archetype: ir.archetype,
    strategy: ir.strategy?.primary || strategyPath,
    renderMode: ir.strategy?.renderMode || ir.optics?.renderMode || 'dom',
    limitations: Array.isArray(ir.strategy?.limitations) ? ir.strategy.limitations : [],
    backdrop: safeBg,
    backdropImage: safeBgImage,
    durationSec: Number(durationSec.toFixed(2)),
    hasInitialVerificationReport: Boolean(hasInitialVerificationReport),
  });
  const controlsJson = JSON.stringify(workbenchProps);
  const codeJson = JSON.stringify(deliveredCode);
  const cssJson = JSON.stringify(deliveredCss);

  return `import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ${componentName}, type ${componentName}Props } from './${componentName}';
import './${componentName}.css';

declare global {
  interface Window {
    renderAt?: (t: number, params?: Record<string, unknown>) => Promise<void>;
    resumeLoop?: () => void;
  }
}

interface WorkbenchControl {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'color' | 'string[]';
  defaultValue: unknown;
  min?: number;
  max?: number;
  step?: number;
  description: string;
}

interface VerificationReport {
  verdict?: string;
  status?: string;
  summary?: string;
  metrics?: Record<string, unknown>;
}

const META = ${metaJson} as const;
const CONTROLS: WorkbenchControl[] = ${controlsJson};
const DELIVERED_TSX: string = ${codeJson};
const DELIVERED_CSS: string = ${cssJson};
const SOURCE_TSX_URL = './${componentName}.tsx';
const SOURCE_CSS_URL = './${componentName}.css';

function formatUsageValue(name: string, value: unknown): string {
  if (typeof value === 'string' && /^[A-Za-z0-9#(),.% -]+$/.test(value)) {
    return name + '=' + JSON.stringify(value);
  }
  return name + '={' + JSON.stringify(value) + '}';
}

function buildUsageSnippet(overrides: Record<string, unknown>): string {
  const entries = Object.entries(overrides).filter(([, v]) => v !== undefined);
  const props = entries.map(([k, v]) => '\\n      ' + formatUsageValue(k, v)).join('');
  const tag =
    entries.length > 0
      ? '<' + META.name + props + '\\n    />'
      : '<' + META.name + ' />';
  return [
    'import { ' + META.name + " } from './" + META.name + "';",
    '',
    'export function Example() {',
    '  return (',
    '    <div',
    '      style={{',
    "        minHeight: '100vh',",
    "        display: 'grid',",
    "        placeItems: 'center',",
    '        background: ' + JSON.stringify(META.backdrop) + ',',
    '        padding: 24,',
    '      }}',
    '    >',
    '      ' + tag,
    '    </div>',
    '  );',
    '}',
    '',
    'export default Example;',
    '',
  ].join('\\n');
}

function verdictTone(verdict: string | undefined): string {
  const v = String(verdict || '').toUpperCase();
  if (v === 'READY') return 'uui-wb-verdict--ready';
  if (v.includes('SUBSTITUTIONS')) return 'uui-wb-verdict--warn';
  if (v === 'NOT READY' || v === 'FAIL') return 'uui-wb-verdict--fail';
  return 'uui-wb-verdict--neutral';
}

function WorkbenchApp() {
  const isBare =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('bare') === '1';

  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const [renderParams, setRenderParams] = useState<Record<string, unknown>>({});
  const [resetNonce, setResetNonce] = useState<number>(0);
  const [liveSources, setLiveSources] = useState<{ tsx: string; css: string }>({
    tsx: DELIVERED_TSX,
    css: DELIVERED_CSS,
  });
  const [sourcesLive, setSourcesLive] = useState<{ tsx: boolean; css: boolean }>({
    tsx: false,
    css: false,
  });
  const [renderTime, setRenderTime] = useState<number | undefined>(undefined);
  const [paused, setPaused] = useState<boolean>(false);
  const [scrubTime, setScrubTime] = useState<number>(0);
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [activeTab, setActiveTab] = useState<'customize' | 'compare' | 'code'>('customize');
  const [codeTab, setCodeTab] = useState<'tsx' | 'css' | 'usage'>('tsx');
  const [copied, setCopied] = useState<string>('');
  const [report, setReport] = useState<VerificationReport | null>(null);
  const [compareLoaded, setCompareLoaded] = useState<boolean>(false);
  const [compareMode, setCompareMode] = useState<'side-by-side' | 'slider'>('side-by-side');
  const [sliderPct, setSliderPct] = useState<number>(50);
  const [hasPairImages, setHasPairImages] = useState<boolean>(false);
  const [hasCombinedImage, setHasCombinedImage] = useState<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  const refreshSources = useCallback(async () => {
    const readText = async (url: string): Promise<string | null> => {
      try {
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) return null;
        return await resp.text();
      } catch {
        return null;
      }
    };
    const [tsxText, cssText] = await Promise.all([
      readText(SOURCE_TSX_URL),
      readText(SOURCE_CSS_URL),
    ]);
    if (!mountedRef.current) return;
    if (tsxText !== null) {
      setLiveSources((prev) => ({ ...prev, tsx: tsxText }));
      setSourcesLive((prev) => ({ ...prev, tsx: true }));
    }
    if (cssText !== null) {
      setLiveSources((prev) => ({ ...prev, css: cssText }));
      setSourcesLive((prev) => ({ ...prev, css: true }));
    }
  }, []);

  const loadVerification = useCallback(async () => {
    try {
      const resp = await fetch('./verification/report.json', { cache: 'no-store' });
      if (!resp.ok) {
        if (mountedRef.current) setCompareLoaded(true);
        return;
      }
      const data = (await resp.json()) as VerificationReport;
      if (!mountedRef.current) return;
      setReport(data);
      const [refRes, buildRes, compRes] = await Promise.all([
        fetch('./verification/ref-0.png', { method: 'HEAD' }).catch(() => null),
        fetch('./verification/build-0.png', { method: 'HEAD' }).catch(() => null),
        fetch('./verification/comparison.png', { method: 'HEAD' }).catch(() => null),
      ]);
      if (!mountedRef.current) return;
      setHasPairImages(Boolean(refRes?.ok && buildRes?.ok));
      setHasCombinedImage(Boolean(compRes?.ok));
      setCompareLoaded(true);
    } catch {
      if (mountedRef.current) setCompareLoaded(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshSources();
    const isAutomated = typeof navigator !== 'undefined' && Boolean(navigator.webdriver);
    if (!isBare && (!isAutomated || META.hasInitialVerificationReport)) {
      void loadVerification();
    }
    return () => {
      mountedRef.current = false;
    };
  }, [isBare, loadVerification, refreshSources]);

  useEffect(() => {
    window.renderAt = async (t: number, params?: Record<string, unknown>) => {
      const nextTime = Number.isFinite(Number(t)) ? Number(t) : 0;
      flushSync(() => {
        setPaused(true);
        setRenderTime(nextTime);
        setScrubTime(nextTime);
        if (params && typeof params === 'object') {
          setRenderParams((prev) => ({ ...prev, ...params }));
        }
      });
      await new Promise<void>((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
      });
    };
    window.resumeLoop = () => {
      flushSync(() => {
        setPaused(false);
        setRenderTime(undefined);
      });
    };
    return () => {
      delete window.renderAt;
      delete window.resumeLoop;
    };
  }, []);

  const componentProps: Record<string, unknown> = isBare
    ? { ...renderParams }
    : { ...overrides, ...renderParams };
  if (renderTime !== undefined) {
    componentProps.time = renderTime;
  }
  if (paused) {
    componentProps.paused = true;
  }

  const element = (
    <${componentName} key={resetNonce} {...(componentProps as ${componentName}Props)} />
  );

  if (isBare) {
    return (
      <div
        className="uui-bare-stage uui-stage"
        style={{
          backgroundColor: META.backdrop,
          backgroundImage: META.backdropImage || undefined,
        }}
      >
        {element}
      </div>
    );
  }

  const updateProp = (name: string, value: unknown) => {
    setOverrides((prev) => ({ ...prev, [name]: value }));
  };

  const handleReset = () => {
    setOverrides({});
    setRenderParams({});
    setResetNonce((n) => n + 1);
  };

  const usageSnippet = buildUsageSnippet(overrides);

  const codeText =
    codeTab === 'tsx'
      ? liveSources.tsx
      : codeTab === 'css'
        ? liveSources.css
        : usageSnippet;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(''), 1400);
    } catch {
      setCopied('');
    }
  };

  const handleDownload = () => {
    const blob = new Blob([usageSnippet], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Example.tsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const verdictLabel = report?.verdict || report?.status || 'UNVERIFIED';

  return (
    <div className="uui-wb">
      <header className="uui-wb-header">
        <div className="uui-wb-brand">
          <span className="uui-wb-title">{META.name}</span>
          <span className="uui-wb-badge">
            {META.strategy} · {META.archetype}
          </span>
          <span className={\`uui-wb-verdict \${verdictTone(verdictLabel)}\`}>{verdictLabel}</span>
        </div>
        <div className="uui-wb-actions">
          <div className="uui-wb-seg" role="group" aria-label="Viewport size">
            <button
              type="button"
              className={viewport === 'desktop' ? 'is-active' : ''}
              onClick={() => setViewport('desktop')}
            >
              Desktop
            </button>
            <button
              type="button"
              className={viewport === 'mobile' ? 'is-active' : ''}
              onClick={() => setViewport('mobile')}
            >
              Mobile
            </button>
          </div>
        </div>
      </header>

      <div className="uui-wb-body">
        <main className="uui-wb-main">
          <div className="uui-wb-stage-wrap">
            <div
              className={\`uui-wb-viewport uui-wb-viewport--\${viewport}\`}
              style={{
                backgroundColor: META.backdrop,
                backgroundImage: META.backdropImage || undefined,
                backgroundSize: META.backdropImage ? 'cover' : undefined,
                backgroundPosition: META.backdropImage ? 'center' : undefined,
              }}
            >
              {element}
            </div>
          </div>

          <div className="uui-wb-timeline">
            <button
              type="button"
              className="uui-wb-btn"
              onClick={() => {
                if (paused || renderTime !== undefined) {
                  setPaused(false);
                  setRenderTime(undefined);
                } else {
                  setPaused(true);
                  setRenderTime(scrubTime);
                }
              }}
            >
              {paused || renderTime !== undefined ? 'Play' : 'Pause'}
            </button>
            <button
              type="button"
              className="uui-wb-btn"
              onClick={() => {
                setPaused(false);
                setScrubTime(0);
                setRenderTime(0);
                requestAnimationFrame(() => setRenderTime(undefined));
              }}
            >
              Replay
            </button>
            <input
              type="range"
              className="uui-wb-scrubber"
              aria-label="Animation timeline"
              min={0}
              max={META.durationSec}
              step={0.01}
              value={scrubTime}
              onChange={(e) => {
                const next = Number(e.target.value);
                setScrubTime(next);
                setPaused(true);
                setRenderTime(next);
              }}
            />
            <span className="uui-wb-time">{scrubTime.toFixed(2)}s</span>
          </div>
        </main>

        <aside className="uui-wb-sidebar">
          <div className="uui-wb-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'customize'}
              className={\`uui-wb-tab \${activeTab === 'customize' ? 'is-active' : ''}\`}
              onClick={() => setActiveTab('customize')}
            >
              Customize
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'compare'}
              className={\`uui-wb-tab \${activeTab === 'compare' ? 'is-active' : ''}\`}
              onClick={() => {
                setActiveTab('compare');
                if (!compareLoaded) void loadVerification();
              }}
            >
              Compare
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'code'}
              className={\`uui-wb-tab \${activeTab === 'code' ? 'is-active' : ''}\`}
              onClick={() => {
                setActiveTab('code');
                void refreshSources();
              }}
            >
              Code
            </button>
          </div>

          <div className="uui-wb-pane">
            {activeTab === 'customize' && (
              <>
                <div className="uui-wb-btn-row">
                  <button type="button" className="uui-wb-btn" onClick={handleReset}>
                    Reset
                  </button>
                  <button
                    type="button"
                    className="uui-wb-btn"
                    onClick={() => void copyText('usage', usageSnippet)}
                  >
                    {copied === 'usage' ? 'Copied' : 'Copy Usage'}
                  </button>
                  <button type="button" className="uui-wb-btn" onClick={handleDownload}>
                    Download Customized
                  </button>
                </div>
                {CONTROLS.length === 0 && (
                  <div className="uui-wb-box">No editable controls declared in IR.</div>
                )}
                {CONTROLS.map((ctrl) => {
                  const val = Object.prototype.hasOwnProperty.call(overrides, ctrl.name)
                    ? overrides[ctrl.name]
                    : ctrl.defaultValue;
                  if (ctrl.type === 'number') {
                    const num = Number(val ?? ctrl.defaultValue ?? 0);
                    const min = ctrl.min ?? 0;
                    const max = ctrl.max ?? Math.max(100, num * 2 || 100);
                    const step = ctrl.step ?? (max <= 2 ? 0.01 : 1);
                    return (
                      <label key={ctrl.name} className="uui-wb-field">
                        <span className="uui-wb-field-row">
                          <span className="uui-wb-label">{ctrl.name}</span>
                          <span className="uui-wb-val">{num}</span>
                        </span>
                        <input
                          type="range"
                          className="uui-wb-scrubber"
                          min={min}
                          max={max}
                          step={step}
                          value={num}
                          onChange={(e) => updateProp(ctrl.name, Number(e.target.value))}
                        />
                      </label>
                    );
                  }
                  if (ctrl.type === 'boolean') {
                    return (
                      <label key={ctrl.name} className="uui-wb-field-row">
                        <span className="uui-wb-label">{ctrl.name}</span>
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => updateProp(ctrl.name, e.target.checked)}
                        />
                      </label>
                    );
                  }
                  if (ctrl.type === 'color') {
                    const str = String(val ?? ctrl.defaultValue ?? '#38bdf8');
                    const hexSwatch = /^#[0-9a-f]{6}$/i.test(str) ? str : '#38bdf8';
                    return (
                      <div key={ctrl.name} className="uui-wb-field">
                        <span className="uui-wb-label" style={{ fontSize: 12 }}>{ctrl.name}</span>
                        <div className="uui-wb-color-row">
                          <input
                            type="color"
                            className="uui-wb-color-swatch"
                            value={hexSwatch}
                            onChange={(e) => updateProp(ctrl.name, e.target.value)}
                          />
                          <input
                            type="text"
                            className="uui-wb-color-text"
                            value={str}
                            onChange={(e) => updateProp(ctrl.name, e.target.value)}
                          />
                        </div>
                      </div>
                    );
                  }
                  if (ctrl.type === 'string[]') {
                    const arr = Array.isArray(val) ? val.map(String) : [];
                    return (
                      <label key={ctrl.name} className="uui-wb-field">
                        <span className="uui-wb-label" style={{ fontSize: 12 }}>{ctrl.name} (comma-separated)</span>
                        <input
                          type="text"
                          className="uui-wb-input"
                          value={arr.join(', ')}
                          onChange={(e) =>
                            updateProp(
                              ctrl.name,
                              e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            )
                          }
                        />
                      </label>
                    );
                  }
                  return (
                    <label key={ctrl.name} className="uui-wb-field">
                      <span className="uui-wb-label" style={{ fontSize: 12 }}>{ctrl.name}</span>
                      <input
                        type="text"
                        className="uui-wb-input"
                        value={String(val ?? '')}
                        onChange={(e) => updateProp(ctrl.name, e.target.value)}
                      />
                    </label>
                  );
                })}
                {META.limitations.length > 0 && (
                  <div className="uui-wb-box">
                    <h4>Honest Limitations</h4>
                    <ul>
                      {META.limitations.map((lim, idx) => (
                        <li key={idx}>{lim}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}

            {activeTab === 'compare' && (
              <>
                <div className="uui-wb-box">
                  <h4>Verification Status</h4>
                  <div>Verdict: <strong>{verdictLabel}</strong></div>
                  {report?.summary && <div style={{ marginTop: 4 }}>{report.summary}</div>}
                </div>
                {hasPairImages && (
                  <>
                    <div className="uui-wb-seg">
                      <button
                        type="button"
                        className={compareMode === 'side-by-side' ? 'is-active' : ''}
                        onClick={() => setCompareMode('side-by-side')}
                      >
                        Side-by-Side
                      </button>
                      <button
                        type="button"
                        className={compareMode === 'slider' ? 'is-active' : ''}
                        onClick={() => setCompareMode('slider')}
                      >
                        Drag Slider
                      </button>
                    </div>
                    {compareMode === 'side-by-side' ? (
                      <div className="uui-wb-compare-grid">
                        <div>
                          <div className="uui-wb-val" style={{ marginBottom: 4 }}>Original</div>
                          <img src="./verification/ref-0.png" alt="Original reference" />
                        </div>
                        <div>
                          <div className="uui-wb-val" style={{ marginBottom: 4 }}>Recreated</div>
                          <img src="./verification/build-0.png" alt="Recreated output" />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className="uui-wb-compare-slider">
                          <img src="./verification/build-0.png" alt="Recreated output" />
                          <div
                            className="uui-wb-compare-overlay"
                            style={{ clipPath: \`inset(0 \${100 - sliderPct}% 0 0)\` }}
                          >
                            <img src="./verification/ref-0.png" alt="Original reference" />
                          </div>
                          <div className="uui-wb-compare-handle" style={{ left: \`\${sliderPct}%\` }} />
                        </div>
                        <input
                          type="range"
                          className="uui-wb-scrubber"
                          style={{ width: '100%', marginTop: 8 }}
                          min={0}
                          max={100}
                          value={sliderPct}
                          aria-label="Comparison split slider"
                          onChange={(e) => setSliderPct(Number(e.target.value))}
                        />
                      </div>
                    )}
                  </>
                )}
                {!hasPairImages && hasCombinedImage && (
                  <img
                    src="./verification/comparison.png"
                    alt="Verification comparison"
                    style={{ width: '100%', borderRadius: 8, border: '1px solid var(--uui-border)' }}
                  />
                )}
                {!hasPairImages && !hasCombinedImage && (
                  <div className="uui-wb-box">
                    No verification screenshots found in <code>./verification/</code> yet. Run <code>verify.mjs</code> to populate visual comparisons.
                  </div>
                )}
              </>
            )}

            {activeTab === 'code' && (
              <>
                <div className="uui-wb-field-row">
                  <div className="uui-wb-seg">
                    <button
                      type="button"
                      className={codeTab === 'tsx' ? 'is-active' : ''}
                      onClick={() => {
                        setCodeTab('tsx');
                        void refreshSources();
                      }}
                    >
                      ${componentName}.tsx
                    </button>
                    <button
                      type="button"
                      className={codeTab === 'css' ? 'is-active' : ''}
                      onClick={() => {
                        setCodeTab('css');
                        void refreshSources();
                      }}
                    >
                      ${componentName}.css
                    </button>
                    <button
                      type="button"
                      className={codeTab === 'usage' ? 'is-active' : ''}
                      onClick={() => setCodeTab('usage')}
                    >
                      Usage
                    </button>
                  </div>
                  <button
                    type="button"
                    className="uui-wb-btn"
                    onClick={() => void copyText('code', codeText)}
                  >
                    {copied === 'code' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="uui-wb-btn-row">
                  <button type="button" className="uui-wb-btn" onClick={handleDownload}>
                    Download Customized
                  </button>
                  <span className="uui-wb-val">
                    {codeTab === 'usage'
                      ? 'generated from current overrides'
                      : sourcesLive[codeTab]
                        ? 'live source'
                        : 'embedded snapshot'}
                  </span>
                </div>
                <pre className="uui-wb-code">
                  <code>{codeText}</code>
                </pre>
                <div className="uui-wb-box">
                  <h4>Integration &amp; Dependencies</h4>
                  <ul>
                    <li>
                      Dependencies: <code>react</code>, <code>react-dom</code>
                    </li>
                    <li>
                      Copy these files: <code>${componentName}.tsx</code>,{' '}
                      <code>${componentName}.css</code>
                    </li>
                  </ul>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

const rootEl = document.getElementById('uui-root');
if (rootEl) {
  createRoot(rootEl).render(<WorkbenchApp />);
}
`;
}

/**
 * Generates `preview.html` for React targets (loads local esbuild bundle `./preview.bundle.css` & `./preview.bundle.js`).
 */
export function buildReactPreviewHtml({ ir = null, componentName }) {
  const safeTitle = escapeHtml(`${componentName} — unmake-ui Workbench`);
  const safeBgImage = sanitizeCssBackgroundImage(ir?.domSlots?.backgroundImage);
  const stageBgCss = safeBgImage
    ? `\n<style id="uui-stage-bg">.uui-bare-stage, .uui-stage { background-image: ${safeBgImage}; }</style>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<link rel="stylesheet" href="./preview.bundle.css" />
<style id="uui-wb-styles">${WORKBENCH_CSS}</style>${stageBgCss}
</head>
<body>
<div id="uui-root"></div>
<script type="module" src="./preview.bundle.js"></script>
</body>
</html>
`;
}

/**
 * Generates `preview.html` for HTML/ESM targets (and preview fallback for non-React targets).
 * Directly `<script type="module">` imports `./<moduleFile>` and `<link rel="stylesheet" href="./<cssFile>">`.
 */
export function buildHtmlPreviewHtml({
  ir,
  componentName,
  moduleFile,
  cssFile,
  strategyPath,
  deliveredCode,
  deliveredCss,
  workbenchProps,
  hasInitialVerificationReport = false,
}) {
  const safeTitle = escapeHtml(`${componentName} — unmake-ui Workbench`);
  const safeBg = sanitizeCssValue(ir.domSlots?.background, '#0b1020');
  const safeBgImage = sanitizeCssBackgroundImage(
    ir.domSlots?.backgroundImage ?? ir.domSlots?.pageBackgroundImage,
  );
  const stageBgCss = safeBgImage
    ? `\n<style id="uui-stage-bg">.uui-bare-stage, .uui-stage { background-image: ${safeBgImage}; }</style>`
    : '';
  const durationSec = Math.max(1, Math.min(20, Number(ir.kinematics?.durationS || 2) * (ir.kinematics?.loop ? 2 : 1.5)));
  const bootConfig = safeJsonForScript({
    name: componentName,
    mountExport: `mount${componentName}`,
    archetype: ir.archetype,
    strategy: ir.strategy?.primary || strategyPath,
    limitations: Array.isArray(ir.strategy?.limitations) ? ir.strategy.limitations : [],
    backdrop: safeBg,
    backdropImage: safeBgImage,
    durationSec: Number(durationSec.toFixed(2)),
    controls: workbenchProps,
    deliveredCode,
    deliveredCss,
    codeFilename: moduleFile,
    cssFilename: cssFile,
    hasInitialVerificationReport: Boolean(hasInitialVerificationReport),
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<link rel="stylesheet" href="./${escapeHtml(cssFile)}" />
<style id="uui-wb-styles">${WORKBENCH_CSS}</style>${stageBgCss}
</head>
<body>
<div id="uui-root"></div>
<script type="module">
import * as Mod from './${escapeHtml(moduleFile)}';

const CFG = ${bootConfig};
const mountFn = Mod[CFG.mountExport] || Mod.default;
const isBare = new URLSearchParams(window.location.search).get('bare') === '1';
const root = document.getElementById('uui-root');

const overrides = {};
const renderParams = {};
const liveSources = {
  js: CFG.deliveredCode,
  css: CFG.deliveredCss,
};
const sourcesLive = { js: false, css: false };
let activeMountContainer = null;
let activeSidebarTab = 'customize';
let codeView = 'js';

function getControlValue(ctrl) {
  if (Object.prototype.hasOwnProperty.call(overrides, ctrl.name)) return overrides[ctrl.name];
  return ctrl.defaultValue;
}

function updateOverride(name, value) {
  overrides[name] = value;
  if (handle && typeof handle.update === 'function') {
    handle.update({ [name]: value });
  }
}

let handle = null;
let paused = false;
let scrubTime = 0;

function mountInto(container) {
  activeMountContainer = container;
  container.textContent = '';
  handle = mountFn(container, {});
  window.renderAt = async (t, params = {}) => {
    paused = true;
    const nextT = Number.isFinite(Number(t)) ? Number(t) : 0;
    scrubTime = nextT;
    if (params && typeof params === 'object' && Object.keys(params).length > 0) {
      Object.assign(renderParams, params);
      if (!isBare) Object.assign(overrides, params);
    }
    if (handle && typeof handle.renderAt === 'function') {
      handle.renderAt(nextT, Object.assign({}, renderParams));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  window.resumeLoop = () => {
    paused = false;
    if (handle && typeof handle.resume === 'function') handle.resume();
    else if (handle && typeof handle.update === 'function') handle.update({ paused: false, time: undefined });
  };
}

if (isBare) {
  const stage = document.createElement('div');
  stage.className = 'uui-bare-stage uui-stage';
  stage.style.backgroundColor = CFG.backdrop;
  if (CFG.backdropImage) {
    stage.style.backgroundImage = CFG.backdropImage;
    stage.style.backgroundSize = 'cover';
    stage.style.backgroundPosition = 'center';
  }
  root.appendChild(stage);
  mountInto(stage);
} else {
  const wb = document.createElement('div');
  wb.className = 'uui-wb';

  // Header
  const header = document.createElement('header');
  header.className = 'uui-wb-header';
  const brand = document.createElement('div');
  brand.className = 'uui-wb-brand';

  const titleEl = document.createElement('span');
  titleEl.className = 'uui-wb-title';
  titleEl.textContent = CFG.name;

  const badge = document.createElement('span');
  badge.className = 'uui-wb-badge';
  badge.textContent = CFG.strategy + ' · ' + CFG.archetype;

  const verdict = document.createElement('span');
  verdict.className = 'uui-wb-verdict uui-wb-verdict--neutral';
  verdict.textContent = 'UNVERIFIED';

  brand.append(titleEl, badge, verdict);

  const actions = document.createElement('div');
  actions.className = 'uui-wb-actions';
  const vpSeg = document.createElement('div');
  vpSeg.className = 'uui-wb-seg';
  const btnDesk = document.createElement('button');
  btnDesk.type = 'button';
  btnDesk.textContent = 'Desktop';
  btnDesk.className = 'is-active';
  const btnMob = document.createElement('button');
  btnMob.type = 'button';
  btnMob.textContent = 'Mobile';
  vpSeg.append(btnDesk, btnMob);
  actions.appendChild(vpSeg);
  header.append(brand, actions);

  // Body
  const body = document.createElement('div');
  body.className = 'uui-wb-body';

  const main = document.createElement('main');
  main.className = 'uui-wb-main';
  const stageWrap = document.createElement('div');
  stageWrap.className = 'uui-wb-stage-wrap';
  const viewportEl = document.createElement('div');
  viewportEl.className = 'uui-wb-viewport uui-wb-viewport--desktop';
  viewportEl.style.backgroundColor = CFG.backdrop;
  if (CFG.backdropImage) {
    viewportEl.style.backgroundImage = CFG.backdropImage;
    viewportEl.style.backgroundSize = 'cover';
    viewportEl.style.backgroundPosition = 'center';
  }
  stageWrap.appendChild(viewportEl);

  btnDesk.addEventListener('click', () => {
    viewportEl.className = 'uui-wb-viewport uui-wb-viewport--desktop';
    btnDesk.classList.add('is-active');
    btnMob.classList.remove('is-active');
  });
  btnMob.addEventListener('click', () => {
    viewportEl.className = 'uui-wb-viewport uui-wb-viewport--mobile';
    btnMob.classList.add('is-active');
    btnDesk.classList.remove('is-active');
  });

  // Timeline bar
  const timeline = document.createElement('div');
  timeline.className = 'uui-wb-timeline';
  const btnPlay = document.createElement('button');
  btnPlay.type = 'button';
  btnPlay.className = 'uui-wb-btn';
  btnPlay.textContent = 'Pause';
  const btnReplay = document.createElement('button');
  btnReplay.type = 'button';
  btnReplay.className = 'uui-wb-btn';
  btnReplay.textContent = 'Replay';
  const scrubber = document.createElement('input');
  scrubber.type = 'range';
  scrubber.className = 'uui-wb-scrubber';
  scrubber.min = '0';
  scrubber.max = String(CFG.durationSec);
  scrubber.step = '0.01';
  scrubber.value = '0';
  const timeLbl = document.createElement('span');
  timeLbl.className = 'uui-wb-time';
  timeLbl.textContent = '0.00s';

  btnPlay.addEventListener('click', () => {
    if (paused) {
      paused = false;
      btnPlay.textContent = 'Pause';
      window.resumeLoop();
    } else {
      paused = true;
      btnPlay.textContent = 'Play';
      void window.renderAt(scrubTime, {});
    }
  });
  btnReplay.addEventListener('click', () => {
    scrubTime = 0;
    scrubber.value = '0';
    timeLbl.textContent = '0.00s';
    paused = false;
    btnPlay.textContent = 'Pause';
    void window.renderAt(0, {}).then(() => window.resumeLoop());
  });
  scrubber.addEventListener('input', () => {
    scrubTime = Number(scrubber.value);
    timeLbl.textContent = scrubTime.toFixed(2) + 's';
    paused = true;
    btnPlay.textContent = 'Play';
    void window.renderAt(scrubTime, {});
  });
  timeline.append(btnPlay, btnReplay, scrubber, timeLbl);
  main.append(stageWrap, timeline);

  // Sidebar
  const sidebar = document.createElement('aside');
  sidebar.className = 'uui-wb-sidebar';
  const tabsBar = document.createElement('div');
  tabsBar.className = 'uui-wb-tabs';
  const pane = document.createElement('div');
  pane.className = 'uui-wb-pane';

  const tabCustomize = document.createElement('button');
  tabCustomize.type = 'button';
  tabCustomize.className = 'uui-wb-tab is-active';
  tabCustomize.textContent = 'Customize';
  const tabCompare = document.createElement('button');
  tabCompare.type = 'button';
  tabCompare.className = 'uui-wb-tab';
  tabCompare.textContent = 'Compare';
  const tabCode = document.createElement('button');
  tabCode.type = 'button';
  tabCode.className = 'uui-wb-tab';
  tabCode.textContent = 'Code';
  tabsBar.append(tabCustomize, tabCompare, tabCode);

  let reportData = null;
  let hasPair = false;
  let hasCombined = false;
  let compareChecked = false;

  function formatJsKey(name) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
  }

  function buildUsageSnippet() {
    const entries = Object.keys(overrides).filter(function (k) {
      return overrides[k] !== undefined;
    });
    let options = '{}';
    if (entries.length > 0) {
      const lines = entries.map(function (k) {
        return '  ' + formatJsKey(k) + ': ' + JSON.stringify(overrides[k]) + ',';
      });
      options = '{\\n' + lines.join('\\n') + '\\n}';
    }
    return [
      'import { ' + CFG.mountExport + " } from './" + CFG.codeFilename + "';",
      '',
      "const el = document.getElementById('app');",
      'const handle = ' + CFG.mountExport + '(el, ' + options + ');',
      '',
      '// Optional: handle.update({ ... });',
      '// Cleanup: handle.destroy();',
      '',
    ].join('\\n');
  }

  function downloadCustomized() {
    const blob = new Blob([buildUsageSnippet()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Example.js';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  async function fetchSourceText(url) {
    try {
      const resp = await fetch(url, { cache: 'no-store' });
      if (!resp.ok) return null;
      return await resp.text();
    } catch {
      return null;
    }
  }

  async function refreshSources() {
    const results = await Promise.all([
      fetchSourceText('./' + CFG.codeFilename),
      fetchSourceText('./' + CFG.cssFilename),
    ]);
    const js = results[0];
    const css = results[1];
    let changed = false;
    if (js !== null && js !== liveSources.js) {
      liveSources.js = js;
      sourcesLive.js = true;
      changed = true;
    }
    if (css !== null && css !== liveSources.css) {
      liveSources.css = css;
      sourcesLive.css = true;
      changed = true;
    }
    if (changed && activeSidebarTab === 'code') renderPane();
  }

  function resetOverrides() {
    for (const k of Object.keys(overrides)) delete overrides[k];
    for (const k of Object.keys(renderParams)) delete renderParams[k];
    if (activeMountContainer) mountInto(activeMountContainer);
    renderPane();
  }

  async function loadVerification() {
    if (compareChecked) return;
    compareChecked = true;
    try {
      const resp = await fetch('./verification/report.json', { cache: 'no-store' });
      if (resp.ok) {
        reportData = await resp.json();
        const v = String(reportData?.verdict || reportData?.status || 'UNVERIFIED');
        verdict.textContent = v;
        const u = v.toUpperCase();
        verdict.className =
          'uui-wb-verdict ' +
          (u === 'READY'
            ? 'uui-wb-verdict--ready'
            : u.includes('SUBSTITUTIONS')
              ? 'uui-wb-verdict--warn'
              : u === 'NOT READY'
                ? 'uui-wb-verdict--fail'
                : 'uui-wb-verdict--neutral');
        const [r1, r2, r3] = await Promise.all([
          fetch('./verification/ref-0.png', { method: 'HEAD' }).catch(() => null),
          fetch('./verification/build-0.png', { method: 'HEAD' }).catch(() => null),
          fetch('./verification/comparison.png', { method: 'HEAD' }).catch(() => null),
        ]);
        hasPair = Boolean(r1?.ok && r2?.ok);
        hasCombined = Boolean(r3?.ok);
        if (activeSidebarTab === 'compare') renderPane();
      }
    } catch {
      // ignore missing verification report
    }
  }

  function renderPane() {
    pane.textContent = '';
    if (activeSidebarTab === 'customize') {
      const actionsRow = document.createElement('div');
      actionsRow.className = 'uui-wb-btn-row';
      const btnReset = document.createElement('button');
      btnReset.type = 'button';
      btnReset.className = 'uui-wb-btn';
      btnReset.textContent = 'Reset';
      btnReset.addEventListener('click', resetOverrides);
      const btnCopyUsage = document.createElement('button');
      btnCopyUsage.type = 'button';
      btnCopyUsage.className = 'uui-wb-btn';
      btnCopyUsage.textContent = 'Copy Usage';
      btnCopyUsage.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(buildUsageSnippet());
          btnCopyUsage.textContent = 'Copied';
          setTimeout(function () {
            btnCopyUsage.textContent = 'Copy Usage';
          }, 1400);
        } catch {
          // ignore clipboard errors
        }
      });
      const btnDownload = document.createElement('button');
      btnDownload.type = 'button';
      btnDownload.className = 'uui-wb-btn';
      btnDownload.textContent = 'Download Customized';
      btnDownload.addEventListener('click', downloadCustomized);
      actionsRow.append(btnReset, btnCopyUsage, btnDownload);
      pane.appendChild(actionsRow);
      if (CFG.controls.length === 0) {
        const box = document.createElement('div');
        box.className = 'uui-wb-box';
        box.textContent = 'No editable controls declared in IR.';
        pane.appendChild(box);
      }
      for (const ctrl of CFG.controls) {
        const field = document.createElement('div');
        field.className = 'uui-wb-field';
        if (ctrl.type === 'number') {
          const row = document.createElement('div');
          row.className = 'uui-wb-field-row';
          const lbl = document.createElement('span');
          lbl.className = 'uui-wb-label';
          lbl.textContent = ctrl.name;
          const valEl = document.createElement('span');
          valEl.className = 'uui-wb-val';
          valEl.textContent = String(getControlValue(ctrl) ?? 0);
          row.append(lbl, valEl);
          const inp = document.createElement('input');
          inp.type = 'range';
          inp.className = 'uui-wb-scrubber';
          inp.min = String(ctrl.min ?? 0);
          inp.max = String(ctrl.max ?? 100);
          inp.step = String(ctrl.step ?? 1);
          inp.value = String(getControlValue(ctrl) ?? 0);
          inp.addEventListener('input', () => {
            const n = Number(inp.value);
            updateOverride(ctrl.name, n);
            valEl.textContent = String(n);
          });
          field.append(row, inp);
        } else if (ctrl.type === 'boolean') {
          const row = document.createElement('label');
          row.className = 'uui-wb-field-row';
          const lbl = document.createElement('span');
          lbl.className = 'uui-wb-label';
          lbl.textContent = ctrl.name;
          const inp = document.createElement('input');
          inp.type = 'checkbox';
          inp.checked = Boolean(getControlValue(ctrl));
          inp.addEventListener('change', () => {
            updateOverride(ctrl.name, inp.checked);
          });
          row.append(lbl, inp);
          field.appendChild(row);
        } else if (ctrl.type === 'color') {
          const lbl = document.createElement('span');
          lbl.className = 'uui-wb-label';
          lbl.style.fontSize = '12px';
          lbl.textContent = ctrl.name;
          const row = document.createElement('div');
          row.className = 'uui-wb-color-row';
          const swatch = document.createElement('input');
          swatch.type = 'color';
          swatch.className = 'uui-wb-color-swatch';
          const strVal = String(getControlValue(ctrl) ?? ctrl.defaultValue ?? '#38bdf8');
          swatch.value = /^#[0-9a-f]{6}$/i.test(strVal) ? strVal : '#38bdf8';
          const txt = document.createElement('input');
          txt.type = 'text';
          txt.className = 'uui-wb-color-text';
          txt.value = strVal;
          swatch.addEventListener('input', () => {
            txt.value = swatch.value;
            updateOverride(ctrl.name, swatch.value);
          });
          txt.addEventListener('input', () => {
            if (/^#[0-9a-f]{6}$/i.test(txt.value)) swatch.value = txt.value;
            updateOverride(ctrl.name, txt.value);
          });
          row.append(swatch, txt);
          field.append(lbl, row);
        } else {
          const lbl = document.createElement('span');
          lbl.className = 'uui-wb-label';
          lbl.style.fontSize = '12px';
          lbl.textContent = ctrl.type === 'string[]' ? ctrl.name + ' (comma-separated)' : ctrl.name;
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'uui-wb-input';
          const curVal = getControlValue(ctrl);
          inp.value = ctrl.type === 'string[]'
            ? (Array.isArray(curVal) ? curVal.join(', ') : '')
            : String(curVal ?? '');
          inp.addEventListener('input', () => {
            const nextVal = ctrl.type === 'string[]'
              ? inp.value.split(',').map((s) => s.trim()).filter(Boolean)
              : inp.value;
            updateOverride(ctrl.name, nextVal);
          });
          field.append(lbl, inp);
        }
        pane.appendChild(field);
      }
      if (CFG.limitations.length > 0) {
        const box = document.createElement('div');
        box.className = 'uui-wb-box';
        const h4 = document.createElement('h4');
        h4.textContent = 'Honest Limitations';
        const ul = document.createElement('ul');
        for (const lim of CFG.limitations) {
          const li = document.createElement('li');
          li.textContent = lim;
          ul.appendChild(li);
        }
        box.append(h4, ul);
        pane.appendChild(box);
      }
    } else if (activeSidebarTab === 'compare') {
      const box = document.createElement('div');
      box.className = 'uui-wb-box';
      const h4 = document.createElement('h4');
      h4.textContent = 'Verification Status';
      const line = document.createElement('div');
      line.textContent = 'Verdict: ' + verdict.textContent;
      box.append(h4, line);
      pane.appendChild(box);
      if (hasPair) {
        let compareMode = 'side-by-side';
        const seg = document.createElement('div');
        seg.className = 'uui-wb-seg';
        const bSide = document.createElement('button');
        bSide.type = 'button';
        bSide.className = 'is-active';
        bSide.textContent = 'Side-by-Side';
        const bSlider = document.createElement('button');
        bSlider.type = 'button';
        bSlider.textContent = 'Drag Slider';
        seg.append(bSide, bSlider);
        const holder = document.createElement('div');

        const drawCompare = () => {
          holder.textContent = '';
          if (compareMode === 'side-by-side') {
            const grid = document.createElement('div');
            grid.className = 'uui-wb-compare-grid';
            const imgRef = document.createElement('img');
            imgRef.src = './verification/ref-0.png';
            imgRef.alt = 'Original';
            const imgBuild = document.createElement('img');
            imgBuild.src = './verification/build-0.png';
            imgBuild.alt = 'Recreated';
            grid.append(imgRef, imgBuild);
            holder.appendChild(grid);
          } else {
            const wrap = document.createElement('div');
            wrap.className = 'uui-wb-compare-slider';
            const imgBuild = document.createElement('img');
            imgBuild.src = './verification/build-0.png';
            imgBuild.alt = 'Recreated';
            const overlay = document.createElement('div');
            overlay.className = 'uui-wb-compare-overlay';
            overlay.style.clipPath = 'inset(0 50% 0 0)';
            const imgRef = document.createElement('img');
            imgRef.src = './verification/ref-0.png';
            imgRef.alt = 'Original';
            overlay.appendChild(imgRef);
            const handleLine = document.createElement('div');
            handleLine.className = 'uui-wb-compare-handle';
            handleLine.style.left = '50%';
            wrap.append(imgBuild, overlay, handleLine);
            const range = document.createElement('input');
            range.type = 'range';
            range.className = 'uui-wb-scrubber';
            range.style.width = '100%';
            range.style.marginTop = '8px';
            range.min = '0';
            range.max = '100';
            range.value = '50';
            range.addEventListener('input', () => {
              const pct = Number(range.value);
              overlay.style.clipPath = 'inset(0 ' + (100 - pct) + '% 0 0)';
              handleLine.style.left = pct + '%';
            });
            holder.append(wrap, range);
          }
        };
        bSide.addEventListener('click', () => {
          compareMode = 'side-by-side';
          bSide.classList.add('is-active');
          bSlider.classList.remove('is-active');
          drawCompare();
        });
        bSlider.addEventListener('click', () => {
          compareMode = 'slider';
          bSlider.classList.add('is-active');
          bSide.classList.remove('is-active');
          drawCompare();
        });
        drawCompare();
        pane.append(seg, holder);
      } else if (hasCombined) {
        const img = document.createElement('img');
        img.src = './verification/comparison.png';
        img.alt = 'Comparison';
        img.style.width = '100%';
        img.style.borderRadius = '8px';
        pane.appendChild(img);
      } else {
        const empty = document.createElement('div');
        empty.className = 'uui-wb-box';
        empty.textContent = 'No verification screenshots found in ./verification/ yet.';
        pane.appendChild(empty);
      }
    } else {
      const topRow = document.createElement('div');
      topRow.className = 'uui-wb-field-row';
      const seg = document.createElement('div');
      seg.className = 'uui-wb-seg';
      const bJs = document.createElement('button');
      bJs.type = 'button';
      bJs.textContent = CFG.codeFilename;
      const bCss = document.createElement('button');
      bCss.type = 'button';
      bCss.textContent = CFG.cssFilename;
      const bUsage = document.createElement('button');
      bUsage.type = 'button';
      bUsage.textContent = 'Usage';
      seg.append(bJs, bCss, bUsage);

      const codeText =
        codeView === 'js'
          ? liveSources.js
          : codeView === 'css'
            ? liveSources.css
            : buildUsageSnippet();

      const bCopy = document.createElement('button');
      bCopy.type = 'button';
      bCopy.className = 'uui-wb-btn';
      bCopy.textContent = 'Copy';
      bCopy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(codeText);
          bCopy.textContent = 'Copied';
          setTimeout(function () {
            bCopy.textContent = 'Copy';
          }, 1400);
        } catch {
          // ignore clipboard errors
        }
      });
      topRow.append(seg, bCopy);

      const statusRow = document.createElement('div');
      statusRow.className = 'uui-wb-btn-row';
      const bDownload = document.createElement('button');
      bDownload.type = 'button';
      bDownload.className = 'uui-wb-btn';
      bDownload.textContent = 'Download Customized';
      bDownload.addEventListener('click', downloadCustomized);
      const statusText = document.createElement('span');
      statusText.className = 'uui-wb-val';
      statusText.textContent =
        codeView === 'usage'
          ? 'generated from current overrides'
          : (codeView === 'js' ? sourcesLive.js : sourcesLive.css)
            ? 'live source'
            : 'embedded snapshot';
      statusRow.append(bDownload, statusText);

      const pre = document.createElement('pre');
      pre.className = 'uui-wb-code';
      const codeEl = document.createElement('code');
      codeEl.textContent = codeText;
      pre.appendChild(codeEl);

      const setCodeView = (next, btn) => {
        codeView = next;
        for (const b of [bJs, bCss, bUsage]) b.classList.remove('is-active');
        btn.classList.add('is-active');
        renderPane();
        void refreshSources();
      };
      bJs.classList.toggle('is-active', codeView === 'js');
      bCss.classList.toggle('is-active', codeView === 'css');
      bUsage.classList.toggle('is-active', codeView === 'usage');
      bJs.addEventListener('click', () => setCodeView('js', bJs));
      bCss.addEventListener('click', () => setCodeView('css', bCss));
      bUsage.addEventListener('click', () => setCodeView('usage', bUsage));

      const depBox = document.createElement('div');
      depBox.className = 'uui-wb-box';
      const depTitle = document.createElement('h4');
      depTitle.textContent = 'Integration & Dependencies';
      const depList = document.createElement('ul');
      const dep1 = document.createElement('li');
      dep1.textContent = 'Dependencies: Zero external dependencies (vanilla ESM + CSS).';
      const dep2 = document.createElement('li');
      dep2.textContent = 'Copy these files: ' + CFG.codeFilename + ', ' + CFG.cssFilename;
      depList.append(dep1, dep2);
      depBox.append(depTitle, depList);

      pane.append(topRow, statusRow, pre, depBox);
    }
  }

  const switchTab = (name, btn) => {
    activeSidebarTab = name;
    for (const b of [tabCustomize, tabCompare, tabCode]) b.classList.remove('is-active');
    btn.classList.add('is-active');
    if (name === 'compare') void loadVerification();
    if (name === 'code') void refreshSources();
    renderPane();
  };
  tabCustomize.addEventListener('click', () => switchTab('customize', tabCustomize));
  tabCompare.addEventListener('click', () => switchTab('compare', tabCompare));
  tabCode.addEventListener('click', () => switchTab('code', tabCode));

  sidebar.append(tabsBar, pane);
  body.append(main, sidebar);
  wb.append(header, body);
  root.appendChild(wb);

  mountInto(viewportEl);
  renderPane();
  void refreshSources();
  if (!navigator.webdriver || CFG.hasInitialVerificationReport) {
    void loadVerification();
  }
}
</script>
</body>
</html>
`;
}
