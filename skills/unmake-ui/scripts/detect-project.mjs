#!/usr/bin/env node
// Project Environment & Stack Detector for unmake-ui v3.0 (by Pranav / @pranavk429).
// Detects framework, TypeScript, Tailwind (none|v3|v4), package manager, recommended
// component directory, emit.mjs --target, and concise copy-paste integration steps.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `Usage: node detect-project.mjs [options]

Detects target project stack so unmake-ui can emit and integrate drop-in components cleanly.

Options:
  --dir <path>   Project root directory to inspect (default: current working directory)
  --json         Emit machine-readable JSON
  -h, --help     Show this help
`;

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: process.cwd() },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

async function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function readTextSafe(filePath) {
  if (!existsSync(filePath)) return '';
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

function detectPackageManager(rootDir, pkg) {
  if (existsSync(join(rootDir, 'bun.lockb')) || existsSync(join(rootDir, 'bun.lock'))) return 'bun';
  if (existsSync(join(rootDir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(rootDir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(rootDir, 'package-lock.json'))) return 'npm';
  const pmField = String(pkg?.packageManager || '').toLowerCase();
  if (pmField.startsWith('bun@')) return 'bun';
  if (pmField.startsWith('pnpm@')) return 'pnpm';
  if (pmField.startsWith('yarn@')) return 'yarn';
  return 'npm';
}

function detectFramework(rootDir, allDeps) {
  if (allDeps.next) {
    if (existsSync(join(rootDir, 'app')) || existsSync(join(rootDir, 'src', 'app'))) {
      return 'nextjs-app';
    }
    return 'nextjs-pages';
  }
  if (allDeps['@remix-run/react'] || allDeps['@remix-run/node'] || allDeps['@react-router/dev']) {
    return 'remix';
  }
  if (allDeps.astro) return 'astro';
  if (allDeps.nuxt || allDeps.vue) return 'vue';
  if (allDeps['@sveltejs/kit'] || allDeps.svelte) return 'svelte';
  if (allDeps.vite && allDeps.react) return 'vite-react';
  if (allDeps.react) return 'react';
  return 'plain-html';
}

async function detectTailwind(rootDir, allDeps) {
  const twVer = String(allDeps.tailwindcss || '').trim();
  if (allDeps['@tailwindcss/vite'] || allDeps['@tailwindcss/postcss']) {
    return 'v4';
  }
  if (twVer) {
    const majorMatch = /(\d+)/.exec(twVer);
    if (majorMatch) {
      const major = Number(majorMatch[1]);
      if (major >= 4) return 'v4';
      if (major === 3) return 'v3';
    }
  }

  const cssCandidates = [
    'src/index.css',
    'src/App.css',
    'src/app/globals.css',
    'app/globals.css',
    'styles/globals.css',
    'src/globals.css',
    'src/styles.css',
    'src/styles/global.css',
    'src/app.css',
  ];
  for (const rel of cssCandidates) {
    const css = await readTextSafe(join(rootDir, rel));
    if (!css) continue;
    if (/@import\s+['"]tailwindcss['"]/i.test(css)) return 'v4';
    if (/@tailwind\s+(?:base|components|utilities)\b/i.test(css)) return 'v3';
  }

  const configCandidates = [
    'tailwind.config.js',
    'tailwind.config.cjs',
    'tailwind.config.mjs',
    'tailwind.config.ts',
  ];
  if (configCandidates.some((f) => existsSync(join(rootDir, f)))) {
    return 'v3';
  }
  return 'none';
}

function detectRecommendedComponentDir(rootDir, framework) {
  const candidates =
    framework === 'svelte'
      ? ['src/lib/components', 'src/components', 'components', 'src']
      : framework === 'nextjs-app' || framework === 'nextjs-pages'
        ? ['src/components', 'components', 'app/components', 'src/ui']
        : framework === 'plain-html'
          ? ['components', 'js', 'src', '.']
          : ['src/components', 'components', 'src/ui', 'app/components', 'src'];

  for (const rel of candidates) {
    if (rel !== '.' && existsSync(join(rootDir, rel))) return rel;
  }

  if (framework === 'svelte') return 'src/lib/components';
  if (framework === 'plain-html') return './components';
  if (existsSync(join(rootDir, 'src'))) return 'src/components';
  if (framework === 'nextjs-app' || framework === 'nextjs-pages') return 'components';
  return 'src/components';
}

function detectRecommendedTarget(framework, allDeps) {
  if (framework === 'vue') return 'vue';
  if (framework === 'svelte') return 'svelte';
  if (framework === 'astro') return allDeps['@astrojs/react'] && allDeps.react ? 'react' : 'html';
  if (framework === 'plain-html') return 'html';
  return 'react';
}

function buildIntegrationSteps({ framework, target, componentDir, typescript }) {
  const steps = [];
  steps.push(`Emit component: node emit.mjs --ir .uui/component.ir.json --target ${target} --out ./dist-component`);

  if (target === 'react') {
    const ext = typescript ? 'tsx' : 'tsx';
    steps.push(`Copy <ComponentName>.${ext} and <ComponentName>.css into ${componentDir}/`);
    if (framework === 'nextjs-app') {
      steps.push(`Add 'use client'; as the first line of ${componentDir}/<ComponentName>.${ext} if imported inside a Server Component.`);
    }
    if (!typescript) {
      steps.push('Note: TypeScript was not detected; either enable TS or strip type annotations from <ComponentName>.tsx.');
    }
    steps.push(`Import and render: import { <ComponentName> } from '${componentDir.startsWith('.') ? componentDir : `./${componentDir}`}/<ComponentName>';`);
  } else if (target === 'vue') {
    steps.push(`Copy <ComponentName>.vue into ${componentDir}/ and import it in your SFC.`);
  } else if (target === 'svelte') {
    steps.push(`Copy <ComponentName>.svelte into ${componentDir}/ and render <ComponentName />.`);
  } else {
    steps.push(`Copy <ComponentName>.js and <ComponentName>.css into ${componentDir}/`);
    steps.push(`Link <ComponentName>.css and call mount<ComponentName>(container, options) from a <script type="module">.`);
  }
  return steps;
}

export async function detectProject(dirPath = process.cwd()) {
  const rootDir = resolve(dirPath);
  const pkg = await readJsonSafe(join(rootDir, 'package.json'));
  const allDeps = {
    ...(pkg?.dependencies || {}),
    ...(pkg?.devDependencies || {}),
    ...(pkg?.peerDependencies || {}),
  };

  const framework = detectFramework(rootDir, allDeps);
  const typescript =
    existsSync(join(rootDir, 'tsconfig.json')) ||
    existsSync(join(rootDir, 'tsconfig.app.json')) ||
    Boolean(allDeps.typescript);
  const tailwind = await detectTailwind(rootDir, allDeps);
  const packageManager = detectPackageManager(rootDir, pkg);
  const recommendedComponentDir = detectRecommendedComponentDir(rootDir, framework);
  const recommendedTarget = detectRecommendedTarget(framework, allDeps);
  const integrationSteps = buildIntegrationSteps({
    framework,
    target: recommendedTarget,
    componentDir: recommendedComponentDir,
    typescript,
  });

  return {
    dir: rootDir,
    hasPackageJson: Boolean(pkg),
    projectName: pkg?.name || null,
    framework,
    typescript,
    tailwind,
    packageManager,
    recommendedComponentDir,
    recommendedTarget,
    integrationSteps,
  };
}

const result = await detectProject(values.dir);
if (values.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`Project: ${result.projectName || '(no package.json)'} (${result.dir})`);
  console.log(`- Framework:       ${result.framework}`);
  console.log(`- TypeScript:      ${result.typescript ? 'yes' : 'no'}`);
  console.log(`- Tailwind CSS:    ${result.tailwind}`);
  console.log(`- Package manager: ${result.packageManager}`);
  console.log(`- Component dir:   ${result.recommendedComponentDir}`);
  console.log(`- Emit target:     ${result.recommendedTarget}`);
  console.log('- Integration steps:');
  for (const step of result.integrationSteps) {
    console.log(`  1. ${step}`.replace(/^  1\./, '  •'));
  }
}
