import Database from '@tauri-apps/plugin-sql';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { runPhase64Migration } from './migrations/phase64Migrate';
import { invoke } from '@tauri-apps/api/core';

type SqliteDrizzleDb = ReturnType<typeof drizzle>;

let dbInstance: SqliteDrizzleDb | null = null;
let dbInitialization: Promise<SqliteDrizzleDb> | null = null;

const initializeDb = async (): Promise<SqliteDrizzleDb> => {
  
  // Inicialização assíncrona do plugin nativo Tauri
  const sqlite = await Database.get('sqlite:retranca.db');
  
  // Garantia de migração (DDL) na inicialização — existing tables
  await sqlite.execute(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,
      categoryTag TEXT NOT NULL, tags TEXT NOT NULL, publishDate TEXT NOT NULL,
      summary TEXT, objective TEXT, keyword TEXT, persona TEXT, cta TEXT,
      internalLinks TEXT, externalLinks TEXT, estimatedTime TEXT, spentTime TEXT,
      notes TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, completedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS checklist_items (
      id TEXT PRIMARY KEY, articleId TEXT NOT NULL, label TEXT NOT NULL,
      completed INTEGER NOT NULL, category TEXT,
      FOREIGN KEY(articleId) REFERENCES articles(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS history_entries (
      id TEXT PRIMARY KEY, articleId TEXT NOT NULL, date TEXT NOT NULL,
      action TEXT NOT NULL,
      FOREIGN KEY(articleId) REFERENCES articles(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS governance_docs (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT, lastUpdated TEXT NOT NULL, content TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gamification_badges (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
      icon TEXT NOT NULL, unlocked INTEGER NOT NULL, unlockedAt TEXT
    );
  `);

  // Run Phase 6.4 Migration (Backup, Expand, Backfill, Verify, Cutover)
  await runPhase64Migration(sqlite);
  await invoke('migrate_article_content');

  // Interceptador Drizzle -> Tauri
  dbInstance = drizzle(async (sql, params, method) => {
    try {
      if (method === 'run') {
        await sqlite.execute(sql, params);
        return { rows: [] };
      } else {
        const result: Record<string, unknown>[] = await sqlite.select(sql, params);
        // O Tauri sqlite.select retorna um array de objetos.
        // O Drizzle sqlite-proxy SEMPRE espera um array de arrays para consultas de leitura.
        const mappedRows = result.map(row => Object.values(row));
        return { rows: mappedRows };
      }
    } catch (e: unknown) {
      console.error('SQL Execution Error:', e);
      throw e;
    }
  });

  return dbInstance;
};

export const getDb = async (): Promise<SqliteDrizzleDb> => {
  if (dbInstance) return dbInstance;
  if (!dbInitialization) {
    dbInitialization = initializeDb().catch(error => {
      dbInitialization = null;
      throw error;
    });
  }
  return dbInitialization;
};
