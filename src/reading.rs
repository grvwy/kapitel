use crate::{
    AppError, AppState, Result,
    auth::require_profile,
    epub::{MAX_IMAGE_BYTES, Manifest, image_content_type},
    media::{open_indexed_file, run_media_worker},
    new_id, now,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use tower_sessions::Session;

#[derive(Deserialize, FromRow, Serialize)]
pub struct Position {
    pub media_file_id: String,
    pub chapter_index: i64,
    pub block_index: i64,
    pub text_offset: i64,
}

async fn epub_output(
    state: &AppState,
    media_file_id: &str,
    arguments: &[&str],
    output_limit_bytes: u64,
) -> Result<Vec<u8>> {
    let _permit = state
        .ebook_work
        .acquire()
        .await
        .map_err(|_| AppError::missing())?;
    let locations: Vec<(String, i64, String)> = sqlx::query_as(
        "SELECT l.relative_path,l.byte_length,l.modified_ns FROM file_locations l JOIN media_files m ON m.id=l.media_file_id WHERE m.id=? AND m.kind='ebook' AND m.content_type='application/epub+zip' AND l.available=1 ORDER BY l.relative_path",
    )
    .bind(media_file_id)
    .fetch_all(&state.database)
    .await?;
    let file = locations
        .into_iter()
        .find_map(|(path, length, modified)| {
            open_indexed_file(&state.config.library_directory, &path, length, &modified)
        })
        .ok_or_else(AppError::missing)?;
    run_media_worker(state, file, arguments, output_limit_bytes)
        .await
        .map_err(|_| AppError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "epub_unreadable",
            "This EPUB content could not be opened. It may be damaged, protected, or use an unsupported format.".into(),
        ))
}

pub async fn start(
    State(state): State<AppState>,
    session: Session,
    Path(media_file_id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    let profile = require_profile(&state, &session).await?;
    let output = epub_output(
        &state,
        &media_file_id,
        &["epub", "manifest"],
        4 * 1024 * 1024,
    )
    .await?;
    let manifest: Manifest = serde_json::from_slice(&output)
        .map_err(|_| AppError::bad("Cannot read the EPUB chapter list"))?;
    let reading_session_id = new_id();
    let mut transaction = state.database.begin_with("BEGIN IMMEDIATE").await?;
    let position: Option<Position> = sqlx::query_as(
        "SELECT media_file_id,chapter_index,block_index,text_offset FROM reading_positions WHERE profile_id=? AND media_file_id=?",
    )
    .bind(&profile.id).bind(&media_file_id).fetch_optional(&mut *transaction).await?;
    sqlx::query("INSERT INTO reading_sessions(profile_id,media_file_id,session_id,chapter_count,last_sequence_number) VALUES(?,?,?,?,0) ON CONFLICT(profile_id,media_file_id) DO UPDATE SET session_id=excluded.session_id,chapter_count=excluded.chapter_count,last_sequence_number=0")
        .bind(&profile.id).bind(&media_file_id).bind(&reading_session_id).bind(manifest.chapters.len() as i64)
        .execute(&mut *transaction).await?;
    transaction.commit().await?;
    Ok(Json(serde_json::json!({
        "reading_session_id": reading_session_id,
        "manifest": manifest,
        "position": position,
    })))
}

pub async fn chapter(
    State(state): State<AppState>,
    session: Session,
    Path((media_file_id, chapter_index)): Path<(String, usize)>,
) -> Result<Response> {
    require_profile(&state, &session).await?;
    if chapter_index >= 4096 {
        return Err(AppError::missing());
    }
    let output = epub_output(
        &state,
        &media_file_id,
        &["epub", "chapter", &chapter_index.to_string()],
        12 * 1024 * 1024,
    )
    .await?;
    Ok(([("content-type", "application/json")], output).into_response())
}

#[derive(Deserialize)]
pub struct ImageQuery {
    path: String,
}

pub async fn image(
    State(state): State<AppState>,
    session: Session,
    Path(media_file_id): Path<String>,
    Query(query): Query<ImageQuery>,
) -> Result<Response> {
    require_profile(&state, &session).await?;
    if query.path.len() > 3072 || query.path.chars().any(char::is_control) {
        return Err(AppError::missing());
    }
    let output = epub_output(
        &state,
        &media_file_id,
        &["epub", "image", &query.path],
        MAX_IMAGE_BYTES,
    )
    .await?;
    let content_type = image_content_type(&output).ok_or_else(AppError::missing)?;
    Ok(([("content-type", content_type)], output).into_response())
}

#[derive(Deserialize)]
pub struct PositionUpdate {
    chapter_index: i64,
    block_index: i64,
    text_offset: i64,
    sequence_number: i64,
}

pub async fn save(
    State(state): State<AppState>,
    session: Session,
    Path(reading_session_id): Path<String>,
    Json(input): Json<PositionUpdate>,
) -> Result<StatusCode> {
    let profile = require_profile(&state, &session).await?;
    if input.chapter_index < 0
        || !(0..=2 * 1024 * 1024).contains(&input.block_index)
        || !(0..=2 * 1024 * 1024).contains(&input.text_offset)
        || input.sequence_number < 1
    {
        return Err(AppError::bad("Invalid reading position or sequence number"));
    }
    let mut transaction = state.database.begin_with("BEGIN IMMEDIATE").await?;
    let active: Option<(String, i64, i64)> = sqlx::query_as(
        "SELECT media_file_id,chapter_count,last_sequence_number FROM reading_sessions WHERE profile_id=? AND session_id=?",
    )
    .bind(&profile.id).bind(&reading_session_id).fetch_optional(&mut *transaction).await?;
    let (media_file_id, chapter_count, last_sequence_number) = active.ok_or_else(|| {
        AppError(
            StatusCode::CONFLICT,
            "session_replaced",
            "Reading moved to another session. Reopen the reader to resume from the saved place."
                .into(),
        )
    })?;
    if input.chapter_index >= chapter_count {
        return Err(AppError::bad("The chapter is outside this EPUB"));
    }
    if input.sequence_number < last_sequence_number {
        return Err(AppError(
            StatusCode::CONFLICT,
            "stale_update",
            "A newer reading position has already been saved".into(),
        ));
    }
    if input.sequence_number == last_sequence_number {
        let previous: (i64, i64, i64) = sqlx::query_as(
            "SELECT chapter_index,block_index,text_offset FROM reading_positions WHERE profile_id=? AND media_file_id=?",
        ).bind(&profile.id).bind(&media_file_id).fetch_one(&mut *transaction).await?;
        if previous != (input.chapter_index, input.block_index, input.text_offset) {
            return Err(AppError::conflict(
                "A sequence number cannot be reused for a different position",
            ));
        }
        return Ok(StatusCode::NO_CONTENT);
    }
    sqlx::query("INSERT INTO reading_positions(profile_id,media_file_id,chapter_index,block_index,text_offset,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(profile_id,media_file_id) DO UPDATE SET chapter_index=excluded.chapter_index,block_index=excluded.block_index,text_offset=excluded.text_offset,updated_at=excluded.updated_at")
        .bind(&profile.id).bind(&media_file_id).bind(input.chapter_index).bind(input.block_index).bind(input.text_offset).bind(now())
        .execute(&mut *transaction).await?;
    sqlx::query("UPDATE reading_sessions SET last_sequence_number=? WHERE session_id=?")
        .bind(input.sequence_number)
        .bind(reading_session_id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
