import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const distDir = path.join(rootDir, 'dist');
const stageDir = path.join(distDir, 'stage');
const zipName = `QuickTrickle-v${manifest.version}.zip`;
const zipPath = path.join(distDir, zipName);

fs.rmSync(stageDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(stageDir, { recursive: true });

// Copy only extension runtime files
fs.copyFileSync(path.join(rootDir, 'manifest.json'), path.join(stageDir, 'manifest.json'));
fs.copyFileSync(path.join(rootDir, 'README.md'), path.join(stageDir, 'README.md'));
fs.cpSync(path.join(rootDir, 'src'), path.join(stageDir, 'src'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'icons'), { recursive: true });
for (const icon of Object.values(manifest.icons || {})) {
  fs.copyFileSync(path.join(rootDir, icon), path.join(stageDir, icon));
}

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
}

fs.rmSync(stageDir, { recursive: true, force: true });
console.log(`Built ${zipPath}`);
