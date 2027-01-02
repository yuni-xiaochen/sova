import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'

export const SCHEMA_VERSION = 7

interface Migration {
  version: number
  name: string
  sql: string
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_storage',
    sql: `
      CREATE TABLE spaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('course', 'research', 'exam', 'interest', 'career')),
        semester TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'pdf' CHECK (kind IN ('pdf', 'markdown', 'epub', 'slides')),
        file_path TEXT NOT NULL,
        content_hash TEXT NOT NULL UNIQUE,
        page_count INTEGER NOT NULL CHECK (page_count >= 1),
        last_read_page INTEGER NOT NULL DEFAULT 1
          CHECK (last_read_page >= 1 AND last_read_page <= page_count),
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_documents_space_id ON documents(space_id);

      CREATE TABLE cards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        tags_text TEXT NOT NULL DEFAULT '',
        source_document_id TEXT,
        source_document_title TEXT,
        source_page INTEGER,
        source_quote TEXT,
        source_highlight_id TEXT,
        related_card_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_cards_source_document_id ON cards(source_document_id);

      CREATE TABLE highlights (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page INTEGER NOT NULL CHECK (page >= 1),
        exact_quote TEXT NOT NULL,
        prefix TEXT,
        suffix TEXT,
        start_offset INTEGER,
        end_offset INTEGER,
        color TEXT NOT NULL CHECK (color IN ('yellow', 'indigo', 'green', 'rose')),
        note TEXT,
        linked_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_highlights_document_id ON highlights(document_id);

      CREATE TABLE card_tags (
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY (card_id, tag)
      );
      CREATE INDEX idx_card_tags_tag ON card_tags(tag);

      CREATE TABLE card_relations (
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        related_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        PRIMARY KEY (card_id, related_card_id)
      );

      CREATE TABLE provider_secrets (
        provider_id TEXT PRIMARY KEY,
        encrypted_key BLOB NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE cards_fts USING fts5(
        title,
        body,
        tags_text,
        content='cards',
        content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER cards_fts_insert AFTER INSERT ON cards BEGIN
        INSERT INTO cards_fts(rowid, title, body, tags_text)
        VALUES (new.rowid, new.title, new.body, new.tags_text);
      END;

      CREATE TRIGGER cards_fts_delete AFTER DELETE ON cards BEGIN
        INSERT INTO cards_fts(cards_fts, rowid, title, body, tags_text)
        VALUES ('delete', old.rowid, old.title, old.body, old.tags_text);
      END;

      CREATE TRIGGER cards_fts_update AFTER UPDATE ON cards BEGIN
        INSERT INTO cards_fts(cards_fts, rowid, title, body, tags_text)
        VALUES ('delete', old.rowid, old.title, old.body, old.tags_text);
        INSERT INTO cards_fts(rowid, title, body, tags_text)
        VALUES (new.rowid, new.title, new.body, new.tags_text);
      END;
    `,
  },
  {
    version: 2,
    name: 'pending_secret_commits',
    sql: `
      CREATE TABLE pending_secret_commits (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        settings_hash TEXT NOT NULL,
        ops_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: 'pending_secret_commit_ids',
    sql: `
      ALTER TABLE pending_secret_commits ADD COLUMN commit_id TEXT;
    `,
  },
  {
    version: 4,
    name: 'highlight_rects',
    sql: `
      ALTER TABLE highlights ADD COLUMN rects_json TEXT;
      ALTER TABLE cards ADD COLUMN source_anchor_json TEXT;
    `,
  },
  {
    version: 5,
    name: 'personal_spaces',
    sql: `
      CREATE TABLE semesters (
        id TEXT PRIMARY KEY, name TEXT NOT NULL,
        starts_on TEXT NOT NULL, ends_on TEXT NOT NULL CHECK (ends_on >= starts_on)
      );
      CREATE TABLE space_semesters (
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
        semester_id TEXT NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
        PRIMARY KEY (space_id, semester_id)
      );
      CREATE INDEX idx_semester_spaces ON space_semesters(semester_id);
      CREATE TABLE semester_selection (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mode TEXT NOT NULL CHECK (mode IN ('all', 'unassigned', 'auto')),
        semester_id TEXT REFERENCES semesters(id) ON DELETE SET NULL
      );
      CREATE TABLE favorite_spaces (
        space_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE
      );
      CREATE TABLE recent_spaces (
        seq INTEGER PRIMARY KEY,
        space_id TEXT NOT NULL UNIQUE REFERENCES spaces(id) ON DELETE CASCADE,
        document_id TEXT REFERENCES documents(id) ON DELETE SET NULL
      );
    `,
  },
  {
    version: 6,
    name: 'card_dates',
    sql: `
      CREATE TABLE card_dates (
        card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('journal','goal','knowledge')),
        inferred INTEGER NOT NULL,
        milestone INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT
      );
      INSERT INTO card_dates (card_id, day, kind, inferred, done)
        SELECT id, coalesce(date(created_at,'localtime'), ''), kind, 1,
          kind='goal' AND EXISTS(SELECT 1 FROM card_tags WHERE card_id=id AND tag='sova:done')
        FROM (
          SELECT id, created_at, CASE
            WHEN source_document_id IS NOT NULL THEN 'knowledge'
            WHEN EXISTS(SELECT 1 FROM card_tags WHERE card_id=id AND tag='sova:goal') THEN 'goal'
            WHEN EXISTS(SELECT 1 FROM card_tags WHERE card_id=id AND tag='sova:journal') THEN 'journal'
            ELSE 'knowledge' END AS kind
          FROM cards
        );
      CREATE INDEX idx_card_dates_day ON card_dates(day DESC, card_id DESC);
      CREATE INDEX idx_card_dates_kind ON card_dates(kind, done, day DESC, card_id DESC);
      CREATE INDEX idx_card_dates_anniversary ON card_dates(substr(day,6), day DESC, card_id DESC);
    `,
  },
  {
    version: 7,
    name: 'portfolio',
    sql: `
      CREATE TABLE achievements (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, type TEXT NOT NULL,
        area TEXT, space_id TEXT REFERENCES spaces(id) ON DELETE SET NULL,
        origin_id TEXT UNIQUE REFERENCES cards(id) ON DELETE SET NULL,
        work TEXT NOT NULL, contribution TEXT NOT NULL, outcome TEXT NOT NULL, reflection TEXT NOT NULL,
        draft INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_achievements_recent ON achievements(updated_at DESC, id DESC);
      -- Keep typed references after their source disappears, so users can repair them.
      CREATE TABLE achievement_evidence (
        achievement_id TEXT NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('card','record','pdf','link')),
        target TEXT NOT NULL, page INTEGER, label TEXT NOT NULL,
        PRIMARY KEY (achievement_id, position)
      );
      CREATE INDEX idx_evidence_source ON achievement_evidence(kind, target);
    `,
  },
]

function appliedVersions(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)
  const version = Number(db.pragma('user_version', { simple: true }))
  return Number.isInteger(version) ? version : 0
}

export function runMigrations(db: Database.Database) {
  const current = appliedVersions(db)
  if (current > SCHEMA_VERSION) {
    throw new Error('Unsupported storage schema version')
  }
  // Early v4 worktrees shipped only the highlights column.
  if (
    current === 4 &&
    !db.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name = 'source_anchor_json'").get()
  ) {
    db.exec('ALTER TABLE cards ADD COLUMN source_anchor_json TEXT')
  }
  const record = db.prepare(
    'INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  )
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    const apply = db.transaction(() => {
      db.exec(migration.sql)
      record.run(migration.version, migration.name, new Date().toISOString())
      db.pragma(`user_version = ${migration.version}`)
    })
    apply()
  }
}

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    runMigrations(db)
    return db
  } catch (error) {
    try {
      db.close()
    } catch {
      // Keep the original open/migration failure.
    }
    throw error
  }
}
