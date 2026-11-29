CREATE TABLE reading_positions (
 profile_id TEXT NOT NULL REFERENCES profiles(id),
 media_file_id TEXT NOT NULL REFERENCES media_files(id),
 chapter_index INTEGER NOT NULL,
 block_index INTEGER NOT NULL,
 text_offset INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(profile_id, media_file_id)
);
CREATE TABLE reading_sessions (
 profile_id TEXT NOT NULL REFERENCES profiles(id),
 media_file_id TEXT NOT NULL REFERENCES media_files(id),
 session_id TEXT NOT NULL UNIQUE,
 chapter_count INTEGER NOT NULL,
 last_sequence_number INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(profile_id, media_file_id)
);
UPDATE schema_version SET version=2;
