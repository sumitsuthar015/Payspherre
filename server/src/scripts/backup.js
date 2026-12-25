// Automated MongoDB backup helper (gzipped mongodump archive).
// Usage: MONGO_URI=... node src/scripts/backup.js  (or npm run backup)
// For cloud deployments, also enable MongoDB Atlas Continuous / Point-in-Time Backups.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const mongoUri = process.env.MONGO_URI;
if (!mongoUri) {
  console.error('Set MONGO_URI before running backup.');
  process.exit(1);
}

const outDir = path.resolve(process.env.BACKUP_DIR || './backups');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const archivePath = path.join(outDir, `paysphere-${stamp}.archive.gz`);

const proc = spawn('mongodump', [`--uri=${mongoUri}`, '--db=paysphere', `--archive=${archivePath}`, '--gzip'], {
  stdio: 'inherit',
});

proc.on('error', (err) => {
  if (err.code === 'ENOENT') {
    console.error('mongodump not found. Install MongoDB Database Tools or use MongoDB Atlas Automated Backups.');
    process.exit(1);
  }
  console.error('Backup failed:', err.message);
  process.exit(1);
});

proc.on('exit', (code) => {
  if (code === 0) {
    console.log(`Backup written to ${archivePath}`);
    process.exit(0);
  }
  process.exit(code || 1);
});
