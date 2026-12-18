import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/;

export function createDatabase(dataDir) {
  const resolvedDataDir = path.resolve(dataDir);
  const uploadsDir = path.join(resolvedDataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const dbPath = path.join(resolvedDataDir, 'puzzle-wall.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      player_name TEXT NOT NULL DEFAULT 'Pemain',
      muted INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_uploads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      creator TEXT NOT NULL,
      file_name TEXT NOT NULL,
      spine_bg TEXT NOT NULL,
      spine_fg TEXT NOT NULL,
      accent TEXT NOT NULL,
      height INTEGER NOT NULL,
      tilt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS records (
      record_key TEXT PRIMARY KEY,
      artwork_id TEXT NOT NULL,
      grid_size INTEGER NOT NULL,
      mode TEXT NOT NULL,
      best_time INTEGER NOT NULL,
      best_moves INTEGER NOT NULL,
      solved_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS solved_artworks (
      artwork_id TEXT PRIMARY KEY,
      solved_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deleted_artworks (
      artwork_id TEXT PRIMARY KEY,
      deleted_at INTEGER NOT NULL
    );
  `);

  db.prepare(`
    INSERT OR IGNORE INTO profile (id, player_name, muted, updated_at)
    VALUES (1, 'Pemain', 0, ?)
  `).run(Date.now());

  function getState() {
    const profileRow = db.prepare('SELECT player_name, muted FROM profile WHERE id = 1').get();
    const uploadRows = db.prepare(`
      SELECT id, title, creator, file_name, spine_bg, spine_fg, accent, height, tilt
      FROM custom_uploads
      ORDER BY created_at DESC
    `).all();
    const recordRows = db.prepare(`
      SELECT record_key, best_time, best_moves, solved_at
      FROM records
    `).all();
    const solvedRows = db.prepare('SELECT artwork_id FROM solved_artworks ORDER BY solved_at ASC').all();
    const deletedRows = db.prepare('SELECT artwork_id FROM deleted_artworks ORDER BY deleted_at ASC').all();

    const records = {};
    for (const row of recordRows) {
      records[row.record_key] = {
        bestTime: row.best_time,
        bestMoves: row.best_moves,
        solvedAt: row.solved_at,
      };
    }

    const customUploads = uploadRows.map((row) => ({
      id: row.id,
      title: row.title,
      creator: row.creator,
      category: 'CUSTOM UPLOAD',
      dataUrl: `/uploads/${row.file_name}`,
      spineBg: row.spine_bg,
      spineFg: row.spine_fg,
      accent: row.accent,
      height: row.height,
      tilt: row.tilt,
    }));

    return {
      storageMode: 'folder-db',
      dataDir: resolvedDataDir,
      playerName: profileRow ? profileRow.player_name : 'Pemain',
      muted: profileRow ? Boolean(profileRow.muted) : false,
      records,
      solvedIds: solvedRows.map((r) => r.artwork_id),
      deletedIds: deletedRows.map((r) => r.artwork_id),
      customUploads,
    };
  }

  function updateProfile({ playerName, muted } = {}) {
    const current = db.prepare('SELECT player_name, muted FROM profile WHERE id = 1').get();
    let nextName = current ? current.player_name : 'Pemain';
    let nextMuted = current ? Boolean(current.muted) : false;

    if (typeof playerName === 'string' && playerName.trim()) {
      nextName = playerName.trim().slice(0, 24);
    }
    if (typeof muted === 'boolean') {
      nextMuted = muted;
    }

    db.prepare(`
      UPDATE profile
      SET player_name = ?, muted = ?, updated_at = ?
      WHERE id = 1
    `).run(nextName, nextMuted ? 1 : 0, Date.now());

    return { playerName: nextName, muted: nextMuted };
  }

  function saveUpload(input = {}) {
    const {
      id,
      title,
      creator,
      imageBase64,
      spineBg = '#25262b',
      spineFg = '#f6f3ec',
      accent = '#f6f3ec',
      height = 106,
      tilt = '0.00',
    } = input;

    if (typeof imageBase64 !== 'string') {
      throw new Error('Data gambar wajib diisi.');
    }
    const match = DATA_URL_RE.exec(imageBase64);
    if (!match) {
      throw new Error('Format gambar harus JPG, PNG, atau WEBP.');
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) {
      throw new Error('Ukuran gambar melebihi batas 5 MB.');
    }

    const rawId = typeof id === 'string' && id.trim()
      ? id.trim()
      : `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      throw new Error('ID upload tidak valid.');
    }

    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const fileName = `${safeId}.${ext}`;
    const filePath = path.join(uploadsDir, fileName);
    fs.writeFileSync(filePath, buffer);

    const safeTitle = (typeof title === 'string' && title.trim() ? title.trim() : 'Custom Foto').slice(0, 24);
    const safeCreator = (typeof creator === 'string' && creator.trim() ? creator.trim() : 'Pemain').slice(0, 24);
    const safeHeight = Math.max(98, Math.min(115, Number(height) || 106));
    const safeTilt = String(tilt || '0.00').slice(0, 8);
    const now = Date.now();

    db.prepare(`
      INSERT OR REPLACE INTO custom_uploads
      (id, title, creator, file_name, spine_bg, spine_fg, accent, height, tilt, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(safeId, safeTitle, safeCreator, fileName, String(spineBg), String(spineFg), String(accent), safeHeight, safeTilt, now);

    return {
      id: safeId,
      title: safeTitle,
      creator: safeCreator,
      category: 'CUSTOM UPLOAD',
      dataUrl: `/uploads/${fileName}`,
      spineBg: String(spineBg),
      spineFg: String(spineFg),
      accent: String(accent),
      height: safeHeight,
      tilt: safeTilt,
    };
  }

  function saveRecord({ artworkId, gridSize, mode, elapsedSeconds, moves } = {}) {
    if (typeof artworkId !== 'string' || !artworkId.trim()) {
      throw new Error('ID artwork wajib diisi.');
    }
    const cleanId = artworkId.trim();
    const cleanGrid = Number(gridSize);
    const cleanMode = mode === 'swap' ? 'swap' : 'sliding';
    const cleanTime = Math.max(0, Math.floor(Number(elapsedSeconds) || 0));
    const cleanMoves = Math.max(0, Math.floor(Number(moves) || 0));

    if (![3, 4, 5].includes(cleanGrid)) {
      throw new Error('Ukuran grid tidak valid.');
    }

    const recordKey = `${cleanId}:${cleanGrid}:${cleanMode}`;
    const existing = db.prepare('SELECT best_time, best_moves, solved_at FROM records WHERE record_key = ?').get(recordKey);
    const now = Date.now();

    if (!existing || cleanTime < existing.best_time) {
      db.prepare(`
        INSERT OR REPLACE INTO records
        (record_key, artwork_id, grid_size, mode, best_time, best_moves, solved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(recordKey, cleanId, cleanGrid, cleanMode, cleanTime, cleanMoves, now);
    }

    db.prepare(`
      INSERT OR IGNORE INTO solved_artworks (artwork_id, solved_at)
      VALUES (?, ?)
    `).run(cleanId, now);

    const updated = db.prepare('SELECT best_time, best_moves, solved_at FROM records WHERE record_key = ?').get(recordKey);
    return {
      recordKey,
      bestTime: updated.best_time,
      bestMoves: updated.best_moves,
      solvedAt: updated.solved_at,
    };
  }

  function resetRecords() {
    db.exec('DELETE FROM records; DELETE FROM solved_artworks;');
    return { ok: true };
  }

  function deleteArtwork(artworkId) {
    if (typeof artworkId !== 'string' || !artworkId.trim()) {
      return { removed: false, isCustom: false };
    }
    const cleanId = artworkId.trim();
    const customRow = db.prepare('SELECT file_name FROM custom_uploads WHERE id = ?').get(cleanId);
    const isCustom = Boolean(customRow);

    if (isCustom) {
      db.prepare('DELETE FROM custom_uploads WHERE id = ?').run(cleanId);
      const safeFile = path.basename(customRow.file_name);
      const filePath = path.join(uploadsDir, safeFile);
      fs.rmSync(filePath, { force: true });
    } else {
      db.prepare('INSERT OR IGNORE INTO deleted_artworks (artwork_id, deleted_at) VALUES (?, ?)').run(cleanId, Date.now());
    }

    db.prepare('DELETE FROM records WHERE artwork_id = ?').run(cleanId);
    db.prepare('DELETE FROM solved_artworks WHERE artwork_id = ?').run(cleanId);
    return { removed: true, isCustom };
  }

  function restoreDeleted() {
    db.exec('DELETE FROM deleted_artworks;');
    return { ok: true };
  }

  function getUploadsDir() {
    return uploadsDir;
  }

  function close() {
    db.close();
  }

  return {
    getState,
    updateProfile,
    saveUpload,
    saveRecord,
    resetRecords,
    deleteArtwork,
    restoreDeleted,
    getUploadsDir,
    close,
  };
}
