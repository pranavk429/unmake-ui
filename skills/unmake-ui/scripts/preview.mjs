#!/usr/bin/env node
// Apple/Framer-Grade Full-Bleed Live Preview Studio for unmake-ui v4.0 (by Pranav / @pranavk429).
// Features:
//   - Full-viewport unclipped stage (safe margin:auto centering + Fit / 100% / Mobile framing)
//   - Floating glass dock (Backdrop, Side-by-Side / Split-Wipe / Onion-Skin Compare, live 60fps badge)
//   - Collapsed-by-default Tweaks drawer auto-discovered from real .tsx Props AST (never stale!)
//   - Hidden-by-default Code/Export modal + ~40ms in-memory esbuild watch + SSE hot-reload
//   - ?bare=1 uncontaminated stage for verify.mjs and autotune.mjs
import { existsSync, readdirSync, statSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as esbuild from 'esbuild';
import { escapeHtml, fail, isPathContained, safeJsonForScript, sanitizeCssValue } from './lib/common.mjs';
import { parseComponentProps } from './lib/prop-parser.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_NODE_MODULES = resolve(SCRIPTS_DIR, 'node_modules');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function findPrimaryTsx(dirPath, explicitEntry) {
  if (explicitEntry) {
    const full = resolve(dirPath, explicitEntry);
    if (existsSync(full) && full.endsWith('.tsx')) return full;
  }
  const entries = readdirSync(dirPath, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.tsx'))
    .map((e) => e.name)
    .filter((n) => !/^(?:Example|preview-entry)\.tsx$/i.test(n) && !/\.(?:test|spec)\.tsx$/i.test(n))
    .sort();
  return entries.length > 0 ? join(dirPath, entries[0]) : null;
}

function discoverReferenceImages(refDir) {
  if (!refDir || !existsSync(refDir)) return [];
  const imgs = [];
  const compPng = join(refDir, 'component.png');
  if (existsSync(compPng)) {
    imgs.push({ label: 'Original', url: '/__uui_ref/component.png' });
  }
  const hoverPng = join(refDir, 'states', 'hover.png');
  if (existsSync(hoverPng)) {
    imgs.push({ label: 'Hover', url: '/__uui_ref/states/hover.png' });
  }
  const framesDir = join(refDir, 'frames');
  if (existsSync(framesDir)) {
    const frameFiles = readdirSync(framesDir)
      .filter((f) => f.endsWith('.png'))
      .sort();
    for (const f of frameFiles) {
      imgs.push({ label: f.replace(/\.png$/, ''), url: `/__uui_ref/frames/${encodeURIComponent(f)}` });
    }
  }
  return imgs;
}

async function detectCapturedBackdrop(refDir) {
  if (!refDir) return '#090d16';
  for (const candidate of [join(refDir, 'forensics.json'), join(dirname(refDir), 'forensics.json')]) {
    if (!existsSync(candidate)) continue;
    try {
      const f = JSON.parse(await readFile(candidate, 'utf8'));
      const bg = f?.target?.pageBackground || f?.colors?.backgroundHex;
      if (bg && typeof bg === 'string') return sanitizeCssValue(bg, '#090d16');
    } catch {}
  }
  return '#090d16';
}

function buildStudioEntrySource(componentRelImport, componentName) {
  return `
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import * as Mod from ${JSON.stringify(componentRelImport)};

const TargetComp = Mod[${JSON.stringify(componentName)}] || Mod.default || Object.values(Mod).find((v) => typeof v === 'function');

const STUDIO_META = window.__UUI_META__ || { name: ${JSON.stringify(componentName)}, controls: [], backdrop: '#090d16', refs: [], sourceTsx: '', sourceCss: '' };

function buildUsageCode(name, overrides) {
  const entries = Object.entries(overrides).filter(([, v]) => v !== undefined);
  const propsStr = entries
    .map(([k, v]) => '  ' + k + '=' + (typeof v === 'string' ? JSON.stringify(v) : '{' + JSON.stringify(v) + '}'))
    .join('\\n');
  const jsx = entries.length ? '<' + name + '\\n' + propsStr + '\\n/>' : '<' + name + ' />';
  return "import { " + name + " } from './" + name + "';\\n\\nexport default function Demo() {\\n  return " + jsx + ";\\n}\\n";
}

function StudioApp() {
  const isBare = new URLSearchParams(window.location.search).get('bare') === '1';
  const [overrides, setOverrides] = useState({});
  const [renderParams, setRenderParams] = useState({});
  const [renderTime, setRenderTime] = useState(undefined);
  const [paused, setPaused] = useState(false);

  const [frameMode, setFrameMode] = useState('fit'); // 'fit' | '100%' | 'mobile'
  const [backdropMode, setBackdropMode] = useState('auto'); // 'auto' | 'dark' | 'light' | 'grid'
  const [compareMode, setCompareMode] = useState('off'); // 'off' | 'side' | 'wipe' | 'onion'
  const [refIdx, setRefIdx] = useState(0);
  const [wipePct, setWipePct] = useState(50);
  const [tweaksOpen, setTweaksOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeTab, setCodeTab] = useState('tsx');
  const [copied, setCopied] = useState('');
  const [fps, setFps] = useState(60);
  const [fitScale, setFitScale] = useState(1);

  const stageRef = useRef(null);
  const measureRef = useRef(null);

  useEffect(() => {
    window.renderAt = async (t, params) => {
      const nextT = Number.isFinite(Number(t)) ? Number(t) : 0;
      flushSync(() => {
        setPaused(true);
        setRenderTime(nextT);
        if (params && typeof params === 'object') {
          setRenderParams((prev) => ({ ...prev, ...params }));
        }
      });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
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

  // Rolling FPS counter (Studio mode only — zero overhead in ?bare=1)
  useEffect(() => {
    if (isBare) return;
    let raf = 0;
    let frames = 0;
    let last = performance.now();
    const tick = (now) => {
      frames++;
      if (now - last >= 600) {
        setFps(Math.min(120, Math.round((frames * 1000) / (now - last))));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isBare]);

  // Auto-Fit scale calculator (only scales down if larger than viewport in 'fit' mode)
  useEffect(() => {
    if (isBare || frameMode !== 'fit') {
      setFitScale(1);
      return;
    }
    const recompute = () => {
      const stage = stageRef.current;
      const inner = measureRef.current;
      if (!stage || !inner) return;
      const availW = Math.max(200, stage.clientWidth - 96);
      const availH = Math.max(200, stage.clientHeight - 130);
      const natW = inner.scrollWidth || inner.offsetWidth || 1;
      const natH = inner.scrollHeight || inner.offsetHeight || 1;
      const s = Math.min(1, availW / natW, availH / natH);
      setFitScale(Number(s.toFixed(3)));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    if (stageRef.current) ro.observe(stageRef.current);
    if (measureRef.current) ro.observe(measureRef.current);
    return () => ro.disconnect();
  }, [isBare, frameMode, overrides]);

  // SSE Hot-Reload listener
  useEffect(() => {
    if (isBare || typeof EventSource === 'undefined') return;
    const es = new EventSource('/__uui_events');
    es.onmessage = (ev) => {
      if (ev.data === 'reload') window.location.reload();
    };
    return () => es.close();
  }, [isBare]);

  const compProps = useMemo(() => {
    const base = isBare ? { ...renderParams } : { ...overrides, ...renderParams };
    if (renderTime !== undefined) base.time = renderTime;
    if (paused) base.paused = true;
    return base;
  }, [isBare, overrides, renderParams, renderTime, paused]);

  const renderedTarget = TargetComp ? React.createElement(TargetComp, compProps) : React.createElement('div', null, 'Component export not found');

  if (isBare) {
    return React.createElement(
      'div',
      {
        className: 'uui-bare-stage',
        style: { background: STUDIO_META.backdrop || '#090d16' },
      },
      renderedTarget,
    );
  }

  const stageBgStyle =
    backdropMode === 'light'
      ? { background: '#f8fafc', color: '#0f172a' }
      : backdropMode === 'dark'
        ? { background: '#09090b', color: '#f8fafc' }
        : backdropMode === 'grid'
          ? {
              backgroundColor: '#0b0e14',
              backgroundImage:
                'linear-gradient(45deg, rgba(255,255,255,0.04) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.04) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.04) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.04) 75%)',
              backgroundSize: '24px 24px',
              backgroundPosition: '0 0, 0 12px, 12px -12px, -12px 0',
            }
          : { background: STUDIO_META.backdrop || '#090d16' };

  const activeRef = STUDIO_META.refs && STUDIO_META.refs[refIdx];
  const copyValue = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(''), 1400);
    } catch {}
  };

  const activeCode =
    codeTab === 'tsx'
      ? STUDIO_META.sourceTsx
      : codeTab === 'css'
        ? STUDIO_META.sourceCss || '/* No separate CSS file */'
        : buildUsageCode(STUDIO_META.name, overrides);

  const stageInner = React.createElement(
    'div',
    {
      ref: measureRef,
      className: 'uui-mount' + (frameMode === 'mobile' ? ' uui-mount--mobile' : ''),
      style: frameMode === 'fit' && fitScale < 1 ? { transform: 'scale(' + fitScale + ')', transformOrigin: 'center center' } : undefined,
    },
    compareMode === 'side' && activeRef
      ? React.createElement(
          'div',
          { className: 'uui-compare-side' },
          React.createElement(
            'div',
            { className: 'uui-compare-col' },
            React.createElement('div', { className: 'uui-compare-label' }, 'Reference · ' + activeRef.label),
            React.createElement('img', { src: activeRef.url, alt: 'Reference', className: 'uui-ref-img' }),
          ),
          React.createElement(
            'div',
            { className: 'uui-compare-col' },
            React.createElement('div', { className: 'uui-compare-label' }, 'Live Build'),
            renderedTarget,
          ),
        )
      : React.createElement(
          'div',
          { className: 'uui-overlay-host' },
          renderedTarget,
          (compareMode === 'onion' || compareMode === 'wipe') && activeRef
            ? React.createElement('img', {
                src: activeRef.url,
                alt: 'Reference Overlay',
                className: 'uui-overlay-ref',
                style:
                  compareMode === 'onion'
                    ? { opacity: 0.48 }
                    : { clipPath: 'inset(0 ' + (100 - wipePct) + '% 0 0)', opacity: 1 },
              })
            : null,
        ),
  );

  return React.createElement(
    'div',
    { className: 'uui-studio-root' },
    React.createElement('div', { id: 'uui-stage', ref: stageRef, className: 'uui-stage', style: stageBgStyle }, stageInner),

    // Wipe slider pill when in wipe compare mode
    compareMode === 'wipe' && activeRef
      ? React.createElement(
          'div',
          { className: 'uui-wipe-bar' },
          React.createElement('span', null, 'Ref'),
          React.createElement('input', {
            type: 'range',
            min: 0,
            max: 100,
            value: wipePct,
            onChange: (e) => setWipePct(Number(e.target.value)),
          }),
          React.createElement('span', null, 'Live'),
        )
      : null,

    // Floating Glass Dock (Bottom-Center)
    React.createElement(
      'div',
      { id: 'uui-dock', className: 'uui-dock', role: 'toolbar', 'aria-label': 'Preview Studio Controls' },
      React.createElement('span', { className: 'uui-dock-name' }, STUDIO_META.name),
      React.createElement('span', { className: 'uui-dock-fps', title: 'Live frame rate' }, fps + ' fps'),
      React.createElement('span', { className: 'uui-dock-sep' }),
      React.createElement(
        'div',
        { className: 'uui-seg' },
        ['fit', '100%', 'mobile'].map((m) =>
          React.createElement(
            'button',
            {
              key: m,
              type: 'button',
              'data-frame': m,
              className: frameMode === m ? 'is-on' : '',
              onClick: () => setFrameMode(m),
            },
            m === 'fit' ? 'Fit' : m === 'mobile' ? 'Mobile' : '100%',
          ),
        ),
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'uui-pill-btn',
          'data-action': 'backdrop',
          onClick: () => {
            const order = ['auto', 'dark', 'light', 'grid'];
            setBackdropMode(order[(order.indexOf(backdropMode) + 1) % order.length]);
          },
        },
        'Bg: ' + backdropMode,
      ),
      STUDIO_META.refs && STUDIO_META.refs.length > 0
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'uui-pill-btn' + (compareMode !== 'off' ? ' is-accent' : ''),
              'data-action': 'compare',
              onClick: () => {
                const order = ['off', 'side', 'wipe', 'onion'];
                setCompareMode(order[(order.indexOf(compareMode) + 1) % order.length]);
              },
            },
            compareMode === 'off' ? 'Compare' : 'Compare: ' + compareMode,
          )
        : null,
      STUDIO_META.refs && STUDIO_META.refs.length > 1 && compareMode !== 'off'
        ? React.createElement(
            'select',
            {
              className: 'uui-pill-select',
              value: refIdx,
              onChange: (e) => setRefIdx(Number(e.target.value)),
            },
            STUDIO_META.refs.map((r, i) => React.createElement('option', { key: r.url, value: i }, r.label)),
          )
        : null,
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'uui-pill-btn' + (tweaksOpen ? ' is-accent' : ''),
          'data-action': 'tweaks',
          onClick: () => setTweaksOpen((o) => !o),
        },
        'Tweaks',
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'uui-pill-btn' + (codeOpen ? ' is-accent' : ''),
          'data-action': 'code',
          onClick: () => setCodeOpen((o) => !o),
        },
        'Code',
      ),
    ),

    // Collapsed-by-default Floating Tweaks Drawer (Real AST Props!)
    tweaksOpen
      ? React.createElement(
          'aside',
          { id: 'uui-tweaks-drawer', className: 'uui-drawer' },
          React.createElement(
            'div',
            { className: 'uui-drawer-head' },
            React.createElement('strong', null, 'Live Tweaks'),
            React.createElement(
              'div',
              { className: 'uui-drawer-actions' },
              React.createElement('button', { type: 'button', onClick: () => setOverrides({}) }, 'Reset'),
              React.createElement('button', { type: 'button', onClick: () => setTweaksOpen(false) }, '✕'),
            ),
          ),
          React.createElement(
            'div',
            { className: 'uui-drawer-body' },
            STUDIO_META.controls.length === 0
              ? React.createElement('p', { className: 'uui-muted' }, 'No editable props exposed on this component yet.')
              : STUDIO_META.controls.map((c) => {
                  const val = Object.prototype.hasOwnProperty.call(overrides, c.name) ? overrides[c.name] : c.defaultValue;
                  return React.createElement(
                    'label',
                    { key: c.name, className: 'uui-field' },
                    React.createElement(
                      'div',
                      { className: 'uui-field-top' },
                      React.createElement('span', null, c.name),
                      React.createElement('span', { className: 'uui-val' }, String(val)),
                    ),
                    c.description ? React.createElement('small', { className: 'uui-desc' }, c.description) : null,
                    c.type === 'boolean'
                      ? React.createElement('input', {
                          type: 'checkbox',
                          'data-prop': c.name,
                          checked: Boolean(val),
                          onChange: (e) => setOverrides((p) => ({ ...p, [c.name]: e.target.checked })),
                        })
                      : c.type === 'number'
                        ? React.createElement('input', {
                            type: 'range',
                            'data-prop': c.name,
                            min: c.min ?? 0,
                            max: c.max ?? 10,
                            step: c.step ?? 0.05,
                            value: Number(val) || 0,
                            onChange: (e) => setOverrides((p) => ({ ...p, [c.name]: Number(e.target.value) })),
                          })
                        : c.type === 'color'
                          ? React.createElement('input', {
                              type: 'color',
                              'data-prop': c.name,
                              value: typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val) ? val : '#38bdf8',
                              onChange: (e) => setOverrides((p) => ({ ...p, [c.name]: e.target.value })),
                            })
                          : c.type === 'enum'
                            ? React.createElement(
                                'select',
                                {
                                  'data-prop': c.name,
                                  value: String(val),
                                  onChange: (e) => setOverrides((p) => ({ ...p, [c.name]: e.target.value })),
                                },
                                (c.options || []).map((opt) => React.createElement('option', { key: opt, value: opt }, opt)),
                              )
                            : React.createElement('input', {
                                type: 'text',
                                'data-prop': c.name,
                                value: String(val ?? ''),
                                onChange: (e) => setOverrides((p) => ({ ...p, [c.name]: e.target.value })),
                              }),
                  );
                }),
          ),
        )
      : null,

    // Hidden-by-default Export / Code Modal
    codeOpen
      ? React.createElement(
          'div',
          { id: 'uui-export-modal', className: 'uui-modal-backdrop', onClick: () => setCodeOpen(false) },
          React.createElement(
            'div',
            { className: 'uui-modal', onClick: (e) => e.stopPropagation() },
            React.createElement(
              'div',
              { className: 'uui-drawer-head' },
              React.createElement(
                'div',
                { className: 'uui-seg' },
                ['tsx', 'css', 'usage'].map((tab) =>
                  React.createElement(
                    'button',
                    { key: tab, type: 'button', className: codeTab === tab ? 'is-on' : '', onClick: () => setCodeTab(tab) },
                    tab.toUpperCase(),
                  ),
                ),
              ),
              React.createElement(
                'div',
                { className: 'uui-drawer-actions' },
                React.createElement(
                  'button',
                  { type: 'button', onClick: () => copyValue(codeTab, activeCode) },
                  copied === codeTab ? 'Copied!' : 'Copy',
                ),
                React.createElement('button', { type: 'button', onClick: () => setCodeOpen(false) }, '✕'),
              ),
            ),
            React.createElement('pre', { className: 'uui-code-pre' }, activeCode),
          ),
        )
      : null,
  );
}

createRoot(document.getElementById('uui-root')).render(React.createElement(StudioApp));
`;
}

const STUDIO_CSS = `
* { box-sizing: border-box; }
html, body, #uui-root { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; }
.uui-bare-stage { width: 100vw; height: 100vh; display: flex; overflow: auto; }
.uui-bare-stage > * { margin: auto; flex-shrink: 0; }
.uui-studio-root { position: relative; width: 100vw; height: 100vh; overflow: hidden; }
.uui-stage { width: 100vw; height: 100vh; overflow: auto; display: flex; }
.uui-mount { margin: auto; flex-shrink: 0; padding: 48px 48px 96px; display: flex; align-items: center; justify-content: center; }
.uui-mount--mobile { width: 390px; max-width: 100%; }
.uui-overlay-host { position: relative; display: inline-flex; }
.uui-overlay-ref { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; pointer-events: none; z-index: 5; }
.uui-compare-side { display: flex; gap: 32px; align-items: flex-start; flex-wrap: wrap; justify-content: center; }
.uui-compare-col { display: flex; flex-direction: column; gap: 10px; align-items: center; }
.uui-compare-label { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: rgba(226,232,240,0.7); }
.uui-ref-img { max-width: 100%; height: auto; border-radius: 8px; box-shadow: 0 12px 40px rgba(0,0,0,0.35); }
.uui-wipe-bar { position: fixed; bottom: 72px; left: 50%; transform: translateX(-50%); z-index: 40; display: flex; align-items: center; gap: 10px; padding: 6px 14px; border-radius: 999px; background: rgba(15,20,30,0.82); backdrop-filter: blur(16px); border: 1px solid rgba(255,255,255,0.12); color: #e2e8f0; font-size: 12px; }
.uui-dock { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); z-index: 50; display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 999px; background: rgba(15, 20, 30, 0.78); backdrop-filter: blur(20px) saturate(160%); -webkit-backdrop-filter: blur(20px) saturate(160%); border: 1px solid rgba(255, 255, 255, 0.13); box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45); color: #f1f5f9; font-size: 12px; transition: opacity 200ms ease; }
.uui-dock-name { font-weight: 600; padding: 0 6px; white-space: nowrap; }
.uui-dock-fps { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #6ee7b7; background: rgba(16,185,129,0.14); padding: 3px 7px; border-radius: 999px; white-space: nowrap; }
.uui-dock-sep { width: 1px; height: 18px; background: rgba(255,255,255,0.14); }
.uui-seg { display: inline-flex; padding: 2px; border-radius: 999px; background: rgba(255,255,255,0.06); }
.uui-seg button, .uui-pill-btn { appearance: none; border: 0; background: transparent; color: #cbd5e1; font-size: 12px; font-weight: 500; padding: 5px 10px; border-radius: 999px; cursor: pointer; white-space: nowrap; transition: background 120ms, color 120ms; }
.uui-seg button.is-on { background: rgba(255,255,255,0.16); color: #fff; }
.uui-pill-btn { background: rgba(255,255,255,0.06); }
.uui-pill-btn:hover, .uui-seg button:hover { color: #fff; background: rgba(255,255,255,0.12); }
.uui-pill-btn.is-accent { background: rgba(56,189,248,0.22); color: #7dd3fc; }
.uui-pill-select { background: rgba(255,255,255,0.08); color: #f1f5f9; border: 1px solid rgba(255,255,255,0.14); border-radius: 999px; padding: 4px 8px; font-size: 11px; }
.uui-drawer { position: fixed; top: 18px; right: 18px; bottom: 78px; width: 300px; z-index: 45; display: flex; flex-direction: column; border-radius: 16px; background: rgba(15, 20, 30, 0.86); backdrop-filter: blur(22px); border: 1px solid rgba(255,255,255,0.13); box-shadow: 0 24px 64px rgba(0,0,0,0.5); color: #f1f5f9; overflow: hidden; }
.uui-drawer-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,0.1); font-size: 13px; }
.uui-drawer-actions { display: flex; gap: 6px; }
.uui-drawer-actions button { appearance: none; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06); color: #e2e8f0; border-radius: 6px; padding: 4px 9px; font-size: 11px; cursor: pointer; }
.uui-drawer-body { flex: 1 1 auto; overflow: auto; padding: 14px; display: flex; flex-direction: column; gap: 14px; }
.uui-field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.uui-field-top { display: flex; justify-content: space-between; align-items: center; font-weight: 500; }
.uui-val { font-family: ui-monospace, monospace; font-size: 11px; color: #94a3b8; }
.uui-desc { font-size: 11px; color: #94a3b8; line-height: 1.35; }
.uui-field input[type="text"], .uui-field select { width: 100%; background: rgba(0,0,0,0.35); color: #f8fafc; border: 1px solid rgba(255,255,255,0.14); border-radius: 6px; padding: 6px 8px; font-size: 12px; }
.uui-field input[type="range"] { width: 100%; accent-color: #38bdf8; }
.uui-muted { color: #94a3b8; font-size: 12px; margin: 0; }
.uui-modal-backdrop { position: fixed; inset: 0; z-index: 60; background: rgba(2,6,14,0.68); backdrop-filter: blur(8px); display: grid; place-items: center; padding: 24px; }
.uui-modal { width: min(820px, 95vw); max-height: 82vh; display: flex; flex-direction: column; border-radius: 16px; background: #0f141e; border: 1px solid rgba(255,255,255,0.14); overflow: hidden; }
.uui-code-pre { margin: 0; padding: 16px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; color: #cbd5e1; white-space: pre; }
`;

export async function startPreviewServer({ dir, entry = null, refDir = null, port = 0, watch: enableWatch = true } = {}) {
  const rootDir = resolve(dir);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Preview directory not found: ${rootDir}`);
  }
  const resolvedRefDir = refDir ? resolve(refDir) : null;
  const primaryTsx = findPrimaryTsx(rootDir, entry);

  let bundleJs = '';
  let bundleCss = '';
  let metaPayload = { name: 'Component', controls: [], backdrop: '#090d16', refs: [], sourceTsx: '', sourceCss: '' };
  let lastBuildError = null;
  const sseClients = new Set();

  async function rebuild() {
    const refs = discoverReferenceImages(resolvedRefDir);
    const backdrop = await detectCapturedBackdrop(resolvedRefDir);

    if (!primaryTsx) {
      metaPayload = { name: basename(rootDir), controls: [], backdrop, refs, sourceTsx: '', sourceCss: '' };
      return;
    }

    try {
      const tsxSource = await readFile(primaryTsx, 'utf8');
      const parsed = parseComponentProps(tsxSource, basename(primaryTsx, '.tsx'));
      const cssCandidate = join(rootDir, `${parsed.componentName}.css`);
      const sourceCss = existsSync(cssCandidate) ? await readFile(cssCandidate, 'utf8') : '';

      const relImport = `./${basename(primaryTsx)}`;
      const virtualEntry = buildStudioEntrySource(relImport, parsed.componentName);

      const res = await esbuild.build({
        stdin: {
          contents: virtualEntry,
          resolveDir: rootDir,
          loader: 'tsx',
          sourcefile: '__uui_studio_entry.tsx',
        },
        bundle: true,
        write: false,
        format: 'esm',
        jsx: 'automatic',
        outdir: rootDir,
        nodePaths: [SCRIPTS_NODE_MODULES],
        logLevel: 'silent',
      });

      const jsFile = res.outputFiles.find((f) => f.path.endsWith('.js'));
      const cssFile = res.outputFiles.find((f) => f.path.endsWith('.css'));
      bundleJs = jsFile ? jsFile.text : '';
      bundleCss = cssFile ? cssFile.text : '';
      lastBuildError = null;
      metaPayload = {
        name: parsed.componentName,
        controls: parsed.controls,
        backdrop,
        refs,
        sourceTsx: tsxSource,
        sourceCss,
      };
    } catch (err) {
      lastBuildError = String(err?.message || err);
    }
  }

  await rebuild();

  let watcher = null;
  let debounceTimer = null;
  if (enableWatch) {
    try {
      watcher = watch(rootDir, { recursive: false }, (_ev, filename) => {
        if (!filename || !/\.(?:tsx|ts|jsx|js|css)$/.test(filename)) return;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          await rebuild();
          for (const res of sseClients) {
            try {
              res.write('data: reload\n\n');
            } catch {}
          }
        }, 70);
      });
    } catch {}
  }

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === '/__uui_events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (pathname === '/__uui_bundle.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      res.end(bundleJs);
      return;
    }

    if (pathname === '/__uui_bundle.css') {
      res.writeHead(200, { 'Content-Type': MIME['.css'], 'Cache-Control': 'no-store' });
      res.end(bundleCss);
      return;
    }

    if (pathname === '/__uui_meta.json') {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ...metaPayload, buildError: lastBuildError }));
      return;
    }

    if (pathname.startsWith('/__uui_ref/') && resolvedRefDir) {
      const rel = pathname.slice('/__uui_ref/'.length);
      const full = resolve(resolvedRefDir, rel);
      if (isPathContained(resolvedRefDir, full) && existsSync(full) && statSync(full).isFile()) {
        const ext = extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(await readFile(full));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    if (pathname === '/' || pathname === '/index.html' || pathname === '/preview.html') {
      if (!primaryTsx && existsSync(join(rootDir, 'index.html'))) {
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(await readFile(join(rootDir, 'index.html')));
        return;
      }
      const fontsLink =
        resolvedRefDir && existsSync(join(resolvedRefDir, 'assets', 'fonts.css'))
          ? '<link rel="stylesheet" href="/__uui_ref/assets/fonts.css" />'
          : '';
      const errorBanner = lastBuildError
        ? `<pre style="position:fixed;inset:16px;z-index:999;background:#450a0a;color:#fecaca;padding:16px;border-radius:12px;overflow:auto;">Build error:\n${escapeHtml(lastBuildError)}</pre>`
        : '';
      const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(metaPayload.name)} — unmake-ui Studio</title>
${fontsLink}
<link rel="stylesheet" href="/__uui_bundle.css" />
<style id="uui-studio-styles">${STUDIO_CSS}</style>
</head>
<body>
<div id="uui-root"></div>
${errorBanner}
<script>window.__UUI_META__ = ${safeJsonForScript(metaPayload)};</script>
<script type="module" src="/__uui_bundle.js"></script>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    // Serve static files from rootDir (e.g. local images/fonts) with strict containment
    const rel = pathname.replace(/^\/+/, '');
    const full = resolve(rootDir, rel);
    if (isPathContained(rootDir, full) && existsSync(full) && statSync(full).isFile()) {
      const ext = extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(await readFile(full));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}/`;

  return {
    url,
    port: actualPort,
    rebuild,
    getBuildError: () => lastBuildError,
    getMeta: () => metaPayload,
    async close() {
      clearTimeout(debounceTimer);
      watcher?.close();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {}
      }
      sseClients.clear();
      await new Promise((r) => server.close(r));
    },
  };
}

// CLI Entrypoint
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      entry: { type: 'string' },
      ref: { type: 'string' },
      port: { type: 'string', default: '0' },
      'no-watch': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(`Usage: node preview.mjs <dir> [--ref .uui/url|.uui/video] [--port 4173] [--entry Component.tsx]`);
    process.exit(values.help ? 0 : 1);
  }

  let autoRef = values.ref || null;
  if (!autoRef) {
    if (existsSync('.uui/url/component.png')) autoRef = '.uui/url';
    else if (existsSync('.uui/video/forensics.json')) autoRef = '.uui/video';
  }

  const srv = await startPreviewServer({
    dir: positionals[0],
    entry: values.entry || null,
    refDir: autoRef,
    port: Number(values.port) || 0,
    watch: !values['no-watch'],
  });

  console.log(`unmake-ui Studio live -> ${srv.url}`);
  if (srv.getBuildError()) {
    console.error(`Build warning: ${srv.getBuildError()}`);
  }
  const stop = async () => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
