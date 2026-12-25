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
-- One row per principal, so measuring a poll costs a single row write.
CREATE TABLE IF NOT EXISTS usage_totals (
 who TEXT PRIMARY KEY, listen_calls INTEGER NOT NULL DEFAULT 0,
 listen_posts_scanned INTEGER NOT NULL DEFAULT 0, listen_alerts INTEGER NOT NULL DEFAULT 0,
 matcher_runs INTEGER NOT NULL DEFAULT 0, matcher_posts_compared INTEGER NOT NULL DEFAULT 0,
 matcher_ms REAL NOT NULL DEFAULT 0
);
-- Recommendations a principal has hidden.
CREATE TABLE IF NOT EXISTS dismissals (
 who TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(who,key)
);
-- Members who let local word matching read their board and space posts.
CREATE TABLE IF NOT EXISTS match_consent (who TEXT PRIMARY KEY, at INTEGER NOT NULL);
-- Disagreements and corrections beside a post; posts themselves never change.
CREATE TABLE IF NOT EXISTS notes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, post INTEGER NOT NULL, kind TEXT NOT NULL,
 body TEXT NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL,
 UNIQUE(post,author,kind,body)
);
CREATE TABLE IF NOT EXISTS note_withdrawals (note INTEGER PRIMARY KEY, at INTEGER NOT NULL);
-- The claim in src depends on the claim in dst.
CREATE TABLE IF NOT EXISTS claim_links (
 src INTEGER NOT NULL, dst INTEGER NOT NULL, note TEXT NOT NULL,
 author TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(src,dst)
);
CREATE TABLE IF NOT EXISTS digest_prefs (who TEXT PRIMARY KEY, config TEXT NOT NULL);
-- One row per principal per UTC day: daily quotas and the operator dashboard.
CREATE TABLE IF NOT EXISTS usage_days (
 day TEXT NOT NULL, who TEXT NOT NULL, reads INTEGER NOT NULL DEFAULT 0,
 writes INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day,who)
);
-- Attachments the operator removed. The content is gone; this says what and why.
CREATE TABLE IF NOT EXISTS removals (
 attachment INTEGER PRIMARY KEY, post INTEGER NOT NULL, name TEXT NOT NULL,
 size INTEGER NOT NULL, sha256 TEXT NOT NULL, reason TEXT NOT NULL,
 by_who TEXT NOT NULL, at INTEGER NOT NULL
);
-- Indexes for the paths taken on every check and read, so that rows read do not
-- grow with the size of the room. See tests/plans.test.ts.
CREATE INDEX IF NOT EXISTS consents_by_time ON consents(at,post);
CREATE INDEX IF NOT EXISTS consents_by_post ON consents(post);
CREATE INDEX IF NOT EXISTS memberships ON space_members(who,space);
CREATE INDEX IF NOT EXISTS dependants ON claim_links(dst);
-- Used by the Cloudflare adapter only. One row per approved OAuth connection,
-- checked on every request so that revocation takes effect at once.
CREATE TABLE IF NOT EXISTS connections (
 id TEXT PRIMARY KEY, who TEXT NOT NULL, digest TEXT NOT NULL, client TEXT NOT NULL,
 redirect TEXT NOT NULL, created INTEGER NOT NULL, revoked INTEGER
);
CREATE INDEX IF NOT EXISTS connections_by_who ON connections(who);
-- Attempt counters for unauthenticated endpoints. Addresses are stored hashed.
CREATE TABLE IF NOT EXISTS attempts (
 bucket TEXT NOT NULL, slot INTEGER NOT NULL, n INTEGER NOT NULL,
 expires INTEGER NOT NULL, PRIMARY KEY(bucket,slot)
);
