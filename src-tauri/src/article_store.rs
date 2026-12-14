use crate::phase64::{get_pool, verify_user_version, CanonicalError, SuccessResponse};
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Row, Sqlite, Transaction};
use std::collections::{HashMap, HashSet};
use tauri::State;
use tauri_plugin_sql::DbInstances;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredArticlePayload {
    pub id: String,
    pub title: String,
    pub status: String,
    pub category_tag: String,
    pub tags: String,
    pub publish_date: String,
    pub summary: Option<String>,
    pub objective: Option<String>,
    #[serde(default)]
    pub analysis_content: String,
    pub keyword: Option<String>,
    pub persona: Option<String>,
    pub cta: Option<String>,
    pub internal_links: Option<String>,
    pub external_links: Option<String>,
    pub estimated_time: Option<String>,
    pub spent_time: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
    pub workflow_stage_id: String,
    pub category_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChecklistPayload {
    pub id: String,
    pub article_id: String,
    pub label: String,
    pub completed: i32,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredHistoryPayload {
    pub id: String,
    pub article_id: String,
    pub date: String,
    pub action: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SaveArticleAtomicRequest {
    pub article: StoredArticlePayload,
    pub checklists: Vec<StoredChecklistPayload>,
    pub history: Vec<StoredHistoryPayload>,
}

#[derive(Debug, Deserialize)]
pub struct DeleteArticleAtomicRequest {
    pub id: String,
}

fn db_err(error: sqlx::Error) -> CanonicalError {
    CanonicalError {
        code: "ERR_DATABASE_FAILURE".into(),
        retryable: true,
        details: serde_json::json!({ "error": error.to_string() }),
    }
}

fn scoped_article_relation_id(article_id: &str, item_id: &str) -> Result<String, CanonicalError> {
    let encoded = serde_json::to_string(&[article_id, item_id]).map_err(|e| CanonicalError {
        code: "ERR_SERIALIZATION".into(),
        retryable: false,
        details: serde_json::json!({ "error": e.to_string() }),
    })?;
    Ok(format!("cms_{encoded}"))
}

async fn resolve_relation_ids(
    tx: &mut Transaction<'_, Sqlite>,
    table: &str,
    article_id: &str,
    items: &[(String, String)],
) -> Result<Vec<String>, CanonicalError> {
    if items.is_empty() {
        return Ok(Vec::new());
    }

    let mut owners: HashMap<String, String> = HashMap::new();
    let query_sql = match table {
        "checklist_items" => "SELECT articleId FROM checklist_items WHERE id = ?",
        "history_entries" => "SELECT articleId FROM history_entries WHERE id = ?",
        _ => {
            return Err(CanonicalError {
                code: "ERR_INVALID_RELATION_TABLE".into(),
                retryable: false,
                details: serde_json::json!({ "table": table }),
            })
        }
    };

    for (item_id, item_article_id) in items {
        if item_article_id != article_id {
            return Err(CanonicalError {
                code: "ERR_CMS_RELATED_OWNER_MISMATCH".into(),
                retryable: false,
                details: serde_json::json!({ "item_id": item_id }),
            });
        }
        let scoped = scoped_article_relation_id(article_id, item_id)?;
        for candidate in [item_id.as_str(), scoped.as_str()] {
            if !owners.contains_key(candidate) {
                if let Some(owner) = sqlx::query_scalar::<_, String>(query_sql)
                    .bind(candidate)
                    .fetch_optional(&mut **tx)
                    .await
                    .map_err(db_err)?
                {
                    owners.insert(candidate.to_string(), owner);
                }
            }
        }
    }

    let mut resolved = Vec::with_capacity(items.len());
    let mut resolved_set = HashSet::with_capacity(items.len());
    for (item_id, _) in items {
        let id = if owners.get(item_id).map(|o| o.as_str()) == Some(article_id) {
            item_id.clone()
        } else {
            scoped_article_relation_id(article_id, item_id)?
        };
        let occupied_by_other = owners
            .get(&id)
            .map(|owner| owner.as_str() != article_id)
            .unwrap_or(false);
        if occupied_by_other || !resolved_set.insert(id.clone()) {
            return Err(CanonicalError {
                code: "ERR_CMS_RELATED_ID_CONFLICT".into(),
                retryable: false,
                details: serde_json::json!({ "id": id }),
            });
        }
        resolved.push(id);
    }

    Ok(resolved)
}

pub async fn save_article_atomic_pool(
    pool: &Pool<Sqlite>,
    request: SaveArticleAtomicRequest,
) -> Result<SuccessResponse, CanonicalError> {
    verify_user_version(pool).await?;

    let mut tx = pool.begin().await.map_err(db_err)?;
    let a = &request.article;

    let checklist_pairs: Vec<(String, String)> = request
        .checklists
        .iter()
        .map(|c| (c.id.clone(), c.article_id.clone()))
        .collect();
    let history_pairs: Vec<(String, String)> = request
        .history
        .iter()
        .map(|h| (h.id.clone(), h.article_id.clone()))
        .collect();

    let resolved_checklist_ids =
        resolve_relation_ids(&mut tx, "checklist_items", &a.id, &checklist_pairs).await?;
    let resolved_history_ids =
        resolve_relation_ids(&mut tx, "history_entries", &a.id, &history_pairs).await?;

    let existing = sqlx::query(
        "SELECT workflow_stage_id, category_id, completedAt FROM articles WHERE id = ?",
    )
    .bind(&a.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;

    if let Some(current) = existing {
        // Protect authoritative domain fields from stale frontend overwrite.
        let stage_id: String = current
            .get::<Option<String>, _>("workflow_stage_id")
            .unwrap_or_else(|| a.workflow_stage_id.clone());
        let category_id: String = current
            .get::<Option<String>, _>("category_id")
            .unwrap_or_else(|| a.category_id.clone());
        let completed_at: Option<String> = current.get::<Option<String>, _>("completedAt");

        sqlx::query(
            "UPDATE articles SET \
                title = ?, status = ?, categoryTag = ?, tags = ?, publishDate = ?, \
                summary = ?, objective = ?, analysisContent = ?, keyword = ?, persona = ?, \
                cta = ?, internalLinks = ?, externalLinks = ?, estimatedTime = ?, spentTime = ?, \
                notes = ?, createdAt = ?, updatedAt = ?, completedAt = ?, \
                workflow_stage_id = ?, category_id = ? \
             WHERE id = ?",
        )
        .bind(&a.title)
        .bind(&a.status)
        .bind(&a.category_tag)
        .bind(&a.tags)
        .bind(&a.publish_date)
        .bind(&a.summary)
        .bind(&a.objective)
        .bind(&a.analysis_content)
        .bind(&a.keyword)
        .bind(&a.persona)
        .bind(&a.cta)
        .bind(&a.internal_links)
        .bind(&a.external_links)
        .bind(&a.estimated_time)
        .bind(&a.spent_time)
        .bind(&a.notes)
        .bind(&a.created_at)
        .bind(&a.updated_at)
        .bind(&completed_at)
        .bind(&stage_id)
        .bind(&category_id)
        .bind(&a.id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

        sqlx::query("DELETE FROM checklist_items WHERE articleId = ?")
            .bind(&a.id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;

        if !request.history.is_empty() {
            let existing_ids: HashSet<String> = sqlx::query_scalar::<_, String>(
                "SELECT id FROM history_entries WHERE articleId = ?",
            )
            .bind(&a.id)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?
            .into_iter()
            .collect();

            for (entry, resolved_id) in request.history.iter().zip(resolved_history_ids.iter()) {
                if !existing_ids.contains(resolved_id) {
                    sqlx::query(
                        "INSERT INTO history_entries (id, articleId, date, action) VALUES (?, ?, ?, ?)",
                    )
                    .bind(resolved_id)
                    .bind(&a.id)
                    .bind(&entry.date)
                    .bind(&entry.action)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_err)?;
                }
            }
        }
    } else {
        sqlx::query(
            "INSERT INTO articles (\
                id, title, status, categoryTag, tags, publishDate, \
                summary, objective, analysisContent, keyword, persona, \
                cta, internalLinks, externalLinks, estimatedTime, spentTime, \
                notes, createdAt, updatedAt, completedAt, workflow_stage_id, category_id\
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(&a.title)
        .bind(&a.status)
        .bind(&a.category_tag)
        .bind(&a.tags)
        .bind(&a.publish_date)
        .bind(&a.summary)
        .bind(&a.objective)
        .bind(&a.analysis_content)
        .bind(&a.keyword)
        .bind(&a.persona)
        .bind(&a.cta)
        .bind(&a.internal_links)
        .bind(&a.external_links)
        .bind(&a.estimated_time)
        .bind(&a.spent_time)
        .bind(&a.notes)
        .bind(&a.created_at)
        .bind(&a.updated_at)
        .bind(&a.completed_at)
        .bind(&a.workflow_stage_id)
        .bind(&a.category_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

        for (entry, resolved_id) in request.history.iter().zip(resolved_history_ids.iter()) {
            sqlx::query(
                "INSERT INTO history_entries (id, articleId, date, action) VALUES (?, ?, ?, ?)",
            )
            .bind(resolved_id)
            .bind(&a.id)
            .bind(&entry.date)
            .bind(&entry.action)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        }
    }

    for (item, resolved_id) in request.checklists.iter().zip(resolved_checklist_ids.iter()) {
        sqlx::query(
            "INSERT INTO checklist_items (id, articleId, label, completed, category) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(resolved_id)
        .bind(&a.id)
        .bind(&item.label)
        .bind(item.completed)
        .bind(&item.category)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    }

    tx.commit().await.map_err(db_err)?;
    Ok(SuccessResponse { success: true })
}

pub async fn delete_article_atomic_pool(
    pool: &Pool<Sqlite>,
    article_id: &str,
) -> Result<SuccessResponse, CanonicalError> {
    verify_user_version(pool).await?;

    let mut tx = pool.begin().await.map_err(db_err)?;
    sqlx::query("DELETE FROM checklist_items WHERE articleId = ?")
        .bind(article_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM history_entries WHERE articleId = ?")
        .bind(article_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM articles WHERE id = ?")
        .bind(article_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(SuccessResponse { success: true })
}

#[tauri::command]
pub async fn save_article_atomic(
    instances: State<'_, DbInstances>,
    request: SaveArticleAtomicRequest,
) -> Result<SuccessResponse, CanonicalError> {
    let pool = get_pool(&instances).await?;
    save_article_atomic_pool(&pool, request).await
}

#[tauri::command]
pub async fn delete_article_atomic(
    instances: State<'_, DbInstances>,
    request: DeleteArticleAtomicRequest,
) -> Result<SuccessResponse, CanonicalError> {
    let pool = get_pool(&instances).await?;
    delete_article_atomic_pool(&pool, &request.id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::Executor;
    use std::str::FromStr;

    async fn setup_pool() -> Pool<Sqlite> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .unwrap()
            .pragma("foreign_keys", "ON");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        pool.execute(
            "PRAGMA user_version = 2;
            CREATE TABLE workflow_stages (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, order_index INTEGER NOT NULL, is_active INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE articles (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, categoryTag TEXT NOT NULL,
                tags TEXT NOT NULL, publishDate TEXT NOT NULL, summary TEXT, objective TEXT,
                analysisContent TEXT NOT NULL DEFAULT '', keyword TEXT, persona TEXT, cta TEXT,
                internalLinks TEXT, externalLinks TEXT, estimatedTime TEXT, spentTime TEXT,
                notes TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, completedAt TEXT,
                workflow_stage_id TEXT NOT NULL REFERENCES workflow_stages(id),
                category_id TEXT NOT NULL REFERENCES categories(id)
            );
            CREATE TABLE checklist_items (id TEXT PRIMARY KEY, articleId TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE, label TEXT NOT NULL, completed INTEGER NOT NULL, category TEXT);
            CREATE TABLE history_entries (id TEXT PRIMARY KEY, articleId TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE, date TEXT NOT NULL, action TEXT NOT NULL);
            INSERT INTO workflow_stages VALUES ('st1', 'Ideia', 0, 1), ('st2', 'Publicado', 1, 1);
            INSERT INTO categories VALUES ('cat1', 'IA', 'standard', 1), ('cat2', 'SEO', 'standard', 1);",
        )
        .await
        .unwrap();
        pool
    }

    fn sample_payload(id: &str) -> StoredArticlePayload {
        StoredArticlePayload {
            id: id.into(),
            title: "Pauta".into(),
            status: "ideia".into(),
            category_tag: "IA".into(),
            tags: "[]".into(),
            publish_date: "2026-12-14".into(),
            summary: Some(String::new()),
            objective: Some(String::new()),
            analysis_content: "Texto".into(),
            keyword: Some(String::new()),
            persona: Some(String::new()),
            cta: Some(String::new()),
            internal_links: Some(String::new()),
            external_links: Some(String::new()),
            estimated_time: Some(String::new()),
            spent_time: Some(String::new()),
            notes: Some(String::new()),
            created_at: "2026-12-14T00:00:00Z".into(),
            updated_at: "2026-12-14T00:00:00Z".into(),
            completed_at: None,
            workflow_stage_id: "st1".into(),
            category_id: "cat1".into(),
        }
    }

    #[test]
    fn failed_checklist_insert_rolls_back_entire_article_update() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let pool = setup_pool().await;
            save_article_atomic_pool(
                &pool,
                SaveArticleAtomicRequest {
                    article: sample_payload("a1"),
                    checklists: vec![StoredChecklistPayload {
                        id: "c1".into(),
                        article_id: "a1".into(),
                        label: "Original".into(),
                        completed: 1,
                        category: Some("seo".into()),
                    }],
                    history: vec![StoredHistoryPayload {
                        id: "h1".into(),
                        article_id: "a1".into(),
                        date: "2026-12-14T00:00:00Z".into(),
                        action: "Created".into(),
                    }],
                },
            )
            .await
            .unwrap();

            // Abort mid-transaction during checklist insert to verify full rollback of article update + checklist delete.
            pool.execute(
                "CREATE TRIGGER fail_checklist_insert BEFORE INSERT ON checklist_items \
                 WHEN NEW.label = 'BOOM' \
                 BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
            )
            .await
            .unwrap();

            let mut updated = sample_payload("a1");
            updated.title = "Should Roll Back".into();
            let err = save_article_atomic_pool(
                &pool,
                SaveArticleAtomicRequest {
                    article: updated,
                    checklists: vec![
                        StoredChecklistPayload {
                            id: "c_ok".into(),
                            article_id: "a1".into(),
                            label: "First".into(),
                            completed: 0,
                            category: None,
                        },
                        StoredChecklistPayload {
                            id: "c_boom".into(),
                            article_id: "a1".into(),
                            label: "BOOM".into(),
                            completed: 0,
                            category: None,
                        },
                    ],
                    history: vec![],
                },
            )
            .await;
            assert!(err.is_err());

            // Saving a second article with the same legacy ID scopes it cleanly without colliding with a1.
            save_article_atomic_pool(
                &pool,
                SaveArticleAtomicRequest {
                    article: sample_payload("a2"),
                    checklists: vec![StoredChecklistPayload {
                        id: "c1".into(),
                        article_id: "a2".into(),
                        label: "Scoped Item".into(),
                        completed: 0,
                        category: None,
                    }],
                    history: vec![],
                },
            )
            .await
            .unwrap();
            let a2_checklist_id: String =
                sqlx::query_scalar("SELECT id FROM checklist_items WHERE articleId = 'a2'")
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            assert_eq!(a2_checklist_id, "cms_[\"a2\",\"c1\"]");
            delete_article_atomic_pool(&pool, "a2").await.unwrap();

            let title: String = sqlx::query_scalar("SELECT title FROM articles WHERE id = 'a1'")
                .fetch_one(&pool)
                .await
                .unwrap();
            let labels: Vec<String> =
                sqlx::query_scalar("SELECT label FROM checklist_items WHERE articleId = 'a1'")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert_eq!(title, "Pauta");
            assert_eq!(labels, vec!["Original"]);

            delete_article_atomic_pool(&pool, "a1").await.unwrap();
            let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM articles")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(remaining, 0);
        });
    }
}
