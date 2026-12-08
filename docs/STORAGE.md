# Local Storage Design

Everything lives in the OS-standard per-user app-data directory
(`app.getPath('userData')` — e.g. `~/Library/Application Support/Folio` on macOS,
`%APPDATA%/Folio` on Windows). Documents themselves are **never** copied there;
files stay where the user keeps them.

Transient Phase 2 work products are the narrow exception: raster pages and sidecar
outputs live under the OS temporary directory for the duration of a job and are removed
at termination. They are never treated as library copies.

## Phase 1 (implemented): versioned JSON stores

| File | Contents | Writes |
|---|---|---|
| `settings.json` | `{ theme, authorName, schemaVersion }` | atomic (tmp+rename) |
| `recents.json` | up to 30 entries + pinned: `{ path, name, lastOpened, pinned, pageCount, lastPage }` (lastPage = remembered reading position) | atomic |
| `backups/` | timestamped copies of originals made **before** any confirmed overwrite; pruned to 20 | copy-before-write |
| `logs/folio.log` | JSON-lines structured log: `{ ts, level, event, …data }` | append |

Rationale: at Phase-1 scale (recents + settings), SQLite would be pure overhead; the
`schemaVersion` field and the store module (`src/main/stores.ts`) give a stable interface
to migrate behind.

## Phase 2 (implemented): journals and temporary workspaces

| Location | Contents | Lifecycle |
|---|---|---|
| `jobs/<uuid>.json` | Versionable `JobRecord`: spec, state, progress, report, typed failure | Atomic per update; terminal history pruned to 100 |
| `recovery/<session-id>.json` | Source fingerprint, page-op log/cursor, renderer annotation snapshot | Removed on save, explicit discard, or clean tab close |
| OS temp `Folio/jobs/<uuid>/` | Page rasters, Tesseract TSV/text-only PDFs, LibreOffice profile/output | Recreated per attempt; recursively removed at termination |

On startup, a job left in `running` becomes `interrupted` and can be retried. Session
replay is refused if source size or modification time changed. No full source PDF bytes
are placed in the recovery journal.

## Phase 5 (planned): SQLite library index

`better-sqlite3`, single file `library.db`, WAL mode. Files remain in place; the DB stores
metadata and index data only.

```sql
CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,        -- absolute; watched for moves
  content_hash TEXT,                -- for duplicate detection
  page_count INTEGER, bytes INTEGER,
  title TEXT, author TEXT,
  status TEXT,                      -- user-defined label (e.g. 'to-review')
  added_at INTEGER, modified_at INTEGER
);
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
CREATE TABLE document_tags (document_id INT, tag_id INT, PRIMARY KEY (document_id, tag_id));
CREATE TABLE collections (id INTEGER PRIMARY KEY, name TEXT, query TEXT);  -- query NULL = manual
CREATE TABLE collection_docs (collection_id INT, document_id INT);
CREATE TABLE watched_folders (id INTEGER PRIMARY KEY, path TEXT, recursive INT);
CREATE TABLE saved_searches (id INTEGER PRIMARY KEY, name TEXT, query TEXT, options TEXT);
CREATE VIRTUAL TABLE fts USING fts5(document_id, page, text);   -- incremental full-text index
CREATE TABLE jobs (id INTEGER PRIMARY KEY, kind TEXT, state TEXT, payload TEXT,
                   progress REAL, error TEXT, created_at INTEGER); -- background queue journal
```

- Indexing is incremental (per page, resumable via `jobs`), background, and cancelable.
- `content_hash` (+ per-page hashes later) powers duplicate detection.
- Deleting a library entry never deletes the file.
