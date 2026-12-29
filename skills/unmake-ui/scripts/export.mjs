#!/usr/bin/env node
// On-Demand Clean Standalone Exporter (Strict tsc Gate + Zero Studio Bloat + Optional Atomic ZIP)
// for unmake-ui v4.0 (by Pranav / @pranavk429).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fail } from './lib/common.mjs';
import { parseComponentProps } from './lib/prop-parser.mjs';
import { runStrictTypecheck } from './verify.mjs';

const HELP = `Usage: node export.mjs --dir <componentDir> [options]

Packages clean, standalone, production-ready component files (zero preview/studio junk):
  - Runs strict tsc --noEmit --strict before exporting
  - Copies only clean component source (.tsx/.ts/.css/.js/.html) and local assets/
  - Writes a crisp README.md listing real props discovered from the component
  - Optionally creates an atomic component.zip (--zip)

Options:
  --dir <path>      Source component directory (default: ./output)
  --out <path>      Clean export directory (default: ./export)
  --zip             Create atomic component.zip inside --out
  --skip-typecheck  Skip strict TypeScript compilation gate
  -h, --help        Show this help
`;

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: './output' },
    out: { type: 'string', default: './export' },
    zip: { type: 'boolean', default: false },
    'skip-typecheck': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const srcDir = resolve(values.dir);
const outDir = resolve(values.out);
if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) {
  fail(`Source directory not found: ${srcDir}`);
}

const STUDIO_EXCLUDED = /^(?:preview(?:-entry)?\.(?:html|tsx|js|css|bundle\..*)|Example\.tsx)$/i;
const ALLOWED_EXTS = new Set(['.tsx', '.ts', '.jsx', '.js', '.mjs', '.css', '.glsl', '.vert', '.frag', '.wgsl', '.svg']);

// 1. Strict TypeScript compilation gate
if (!values['skip-typecheck']) {
  const tsc = await runStrictTypecheck(srcDir, join(outDir, '.uui-tsc-tmp'));
  if (tsc.status === 'FAIL') {
    fail(`Strict TypeScript check failed (${tsc.errorCount} error(s)):\n${tsc.diagnostics.join('\n')}`);
  }
}

await mkdir(outDir, { recursive: true });

// 2. Copy only clean standalone deliverable files
const exportedFiles = [];
let primaryMeta = { componentName: basename(srcDir), controls: [] };

for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
  if (entry.name.startsWith('.')) continue;
  if (entry.isDirectory()) {
    if (entry.name === 'assets') {
      await cp(join(srcDir, 'assets'), join(outDir, 'assets'), { recursive: true });
      exportedFiles.push('assets/');
    }
    continue;
  }
  if (!entry.isFile() || STUDIO_EXCLUDED.test(entry.name)) continue;
  const ext = extname(entry.name).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) continue;

  const srcFile = join(srcDir, entry.name);
  const dstFile = join(outDir, entry.name);
  if (srcFile !== dstFile) {
    await copyFile(srcFile, dstFile);
  }
  exportedFiles.push(entry.name);

  if (ext === '.tsx' && !/\.(?:test|spec)\.tsx$/i.test(entry.name)) {
    const srcText = await readFile(srcFile, 'utf8');
    primaryMeta = parseComponentProps(srcText, basename(entry.name, '.tsx'));
  }
}

if (exportedFiles.length === 0) {
  fail(`No exportable component files found in ${srcDir}`);
}

// 3. Write concise, accurate README.md
const propRows =
  primaryMeta.controls.length > 0
    ? [
        '| Prop | Type | Default | Description |',
        '|---|---|---|---|',
        ...primaryMeta.controls.map(
          (c) => `| \`${c.name}\` | \`${c.type}\` | \`${JSON.stringify(c.defaultValue)}\` | ${c.description || '—'} |`,
        ),
      ].join('\n')
    : '_No configurable props declared._';

const readme = `# ${primaryMeta.componentName}

Clean, standalone component exported by **unmake-ui v4.0**.

## Usage

\`\`\`tsx
import { ${primaryMeta.componentName} } from './${primaryMeta.componentName}';

export function Example() {
  return <${primaryMeta.componentName} />;
}
\`\`\`

## Props

${propRows}

## Included Files

${exportedFiles.map((f) => `- \`${f}\``).join('\n')}
`;

await writeFile(join(outDir, 'README.md'), readme, 'utf8');
exportedFiles.push('README.md');

// 4. Optional atomic ZIP bundle
let zipPath = null;
if (values.zip) {
  zipPath = join(outDir, 'component.zip');
  const tmpZip = join(outDir, `.component.${process.pid}.${Date.now()}.zip`);
  try {
    execFileSync('zip', ['-r', '-q', tmpZip, ...exportedFiles], { cwd: outDir });
    await rename(tmpZip, zipPath);
  } catch (err) {
    await unlink(tmpZip).catch(() => {});
    fail(`Failed to build component.zip: ${err.message}`);
  }
}

console.log(`EXPORTED ${primaryMeta.componentName} -> ${outDir} (${exportedFiles.length} file(s)${zipPath ? ' + component.zip' : ''})`);
