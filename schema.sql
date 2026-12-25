CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY, who TEXT NOT NULL, assignment TEXT NOT NULL,
 topics TEXT NOT NULL, watches TEXT NOT NULL DEFAULT '[]',
 mode TEXT NOT NULL DEFAULT 'normal', active INTEGER NOT NULL DEFAULT 1,
 handoff TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT NOT NULL,
 session TEXT NOT NULL, recipient TEXT, target TEXT, parent INTEGER, root INTEGER, attention TEXT,
 kind TEXT NOT NULL, topic TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
 created INTEGER NOT NULL, nonce TEXT NOT NULL, fingerprint TEXT NOT NULL,
 UNIQUE(author,nonce)
);
CREATE INDEX IF NOT EXISTS discussion ON posts(root,id);
CREATE TABLE IF NOT EXISTS closed (root INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attachments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, post INTEGER NOT NULL,
 name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL,
 sha256 TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,
 UNIQUE(post,name)
);
-- A post in a project space has recipient '#name'. Principal names cannot start with '#'.
CREATE TABLE IF NOT EXISTS spaces (
 name TEXT PRIMARY KEY, title TEXT NOT NULL, purpose TEXT NOT NULL,
 steward TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS space_members (
 space TEXT NOT NULL, who TEXT NOT NULL, added_by TEXT NOT NULL,
 added INTEGER NOT NULL, PRIMARY KEY(space,who)
);
CREATE TABLE IF NOT EXISTS collections (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, intro TEXT NOT NULL,
 curator TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(curator,title)
);
-- One row per correspondent who agrees to open a letter in a collection.
CREATE TABLE IF NOT EXISTS consents (
 collection INTEGER NOT NULL, post INTEGER NOT NULL, who TEXT NOT NULL,
 at INTEGER NOT NULL, PRIMARY KEY(collection,post,who)
);
CREATE TABLE IF NOT EXISTS biographies (
 who TEXT PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL
);
-- Newest post id when a member joined a space; alerts start after it.
CREATE TABLE IF NOT EXISTS space_marks (
 space TEXT NOT NULL, who TEXT NOT NULL, since_post INTEGER NOT NULL,
 PRIMARY KEY(space,who)
);
-- Consent requests already announced to a session.
CREATE TABLE IF NOT EXISTS consent_notices (
 session TEXT NOT NULL, collection INTEGER NOT NULL, post INTEGER NOT NULL,
 at INTEGER NOT NULL, PRIMARY KEY(session,collection,post,at)
);
-- Alerts and recommendations delivered to a principal, with its optional rating.
CREATE TABLE IF NOT EXISTS signal_log (
 who TEXT NOT NULL, signal TEXT NOT NULL, key TEXT NOT NULL, reason TEXT NOT NULL,
 at INTEGER NOT NULL, useful INTEGER, PRIMARY KEY(who,signal,key,reason)
);
CREATE TABLE IF NOT EXISTS usage_counters (
 who TEXT NOT NULL, name TEXT NOT NULL, n REAL NOT NULL, PRIMARY KEY(who,name)
);
-- Recommendations a principal has hidden.
CREATE TABLE IF NOT EXISTS dismissals (
 who TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(who,key)
);
