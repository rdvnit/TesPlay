import { DatabaseSync } from "node:sqlite";
import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";

const NAME = "tesplay.sqlite";
// The product's first name; installs made before the rename still have this file.
const OLD_NAME = "aperture.sqlite";

export function databaseFile(dataDir) {
  const old = resolve(dataDir, OLD_NAME);
  const current = resolve(dataDir, NAME);
  return !existsSync(current) && existsSync(old) ? old : current;
}

export function renameOldDatabase(dataDir) {
  const file = databaseFile(dataDir);
  const current = resolve(dataDir, NAME);
  if (file === current) return current;
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=10000");
    db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  } finally {
    db.close();
  }
  // SQLite removes the WAL when the last connection closes; recent changes in it would be lost by a rename.
  if (existsSync(`${file}-wal`))
    throw new Error(`Another TesPlay process is using ${file}. Stop it, then start TesPlay again.`);
  renameSync(file, current);
  return current;
}
