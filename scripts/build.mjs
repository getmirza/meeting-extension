// Builds the store packages into dist/:
//   mirza-meeting-chromium-<version>.zip  Chrome, Edge, Brave and Opera (one package)
//   mirza-meeting-firefox-<version>.zip   Firefox (manifest.firefox.json merged over manifest.json)
// Usage: node scripts/build.mjs   (needs the zip command)
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

// Only what the extension loads; tests and tooling stay out of the stores.
const FILES = [
  'audio.js', 'auth-flow.js', 'capture.js', 'config.js', 'device-auth.js', 'login-view.js',
  'mic-permission.html', 'mic-permission.js', 'offscreen.html', 'offscreen.js',
  'popup.css', 'popup.html', 'popup.js', 'realtime-session.js', 'recorder-state.js',
  'service-worker.js', 'transcriber.js', 'fonts', 'icons', 'firefox',
];
const CHROMIUM_ONLY = ['offscreen.html', 'offscreen.js', 'mic-permission.html', 'mic-permission.js'];

const readJson = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'));

function firefoxManifest(base) {
  const { '//': _note, ...overrides } = readJson('manifest.firefox.json');
  return { ...base, ...overrides };
}

function build(target, manifest) {
  const dir = join(dist, target);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = target === 'firefox' ? FILES.filter((name) => !CHROMIUM_ONLY.includes(name)) : FILES;
  for (const name of files) cpSync(join(root, name), join(dir, name), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const zip = join(dist, `mirza-meeting-${target}-${manifest.version}.zip`);
  rmSync(zip, { force: true });
  execFileSync('zip', ['-qrX', zip, '.'], { cwd: dir });
  console.log(zip);
  return dir;
}

const base = readJson('manifest.json');
build('chromium', base);
build('firefox', firefoxManifest(base));
