#!/usr/bin/env node
// E2E fixture writer for design 38 plan-checkpoint specs.
//
// The dev DB has an FTS5 trigger on `messages` (messages_after_insert), so the
// macOS `sqlite3` CLI cannot be used (its bundled build lacks fts5). Better-
// sqlite3 from the server package has fts5 and is the same driver the server
// uses, so the rows land exactly as production writes them.
//
// stdin: { db, sessionId, rows: [{ id, role, content, metadata, createdAt }], lastAt }

const { createRequire } = require('module')
const SERVER_PKG = process.env.OCTO_SERVER_PKG || '/Users/xzf/Projects/ai/XzhiF/open-octopus/packages/server/package.json'
const req = createRequire(SERVER_PKG)
const Database = req('better-sqlite3')

const input = JSON.parse(require('fs').readFileSync(0, 'utf8'))
const db = new Database(input.db)
try {
  const insert = db.prepare(
    `INSERT INTO messages (id, session_id, role, content, type, metadata, tool_calls, is_summary, is_compressed, is_edited, source, created_at)
     VALUES (?, ?, ?, ?, 'text', ?, NULL, 0, 0, 0, 'main', ?)`,
  )
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM messages WHERE session_id = ?').run(input.sessionId)
    for (const row of input.rows) {
      insert.run(row.id, input.sessionId, row.role, row.content, row.metadata, row.createdAt)
    }
    db.prepare('UPDATE sessions SET last_message_at = ?, updated_at = ? WHERE id = ?').run(
      input.lastAt,
      input.lastAt,
      input.sessionId,
    )
  })
  tx()
  process.stdout.write(`seeded ${input.rows.length} rows into ${input.sessionId}\n`)
} finally {
  db.close()
}
