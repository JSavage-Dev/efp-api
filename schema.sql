CREATE TABLE dist (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, a_key TEXT NOT NULL, b_key TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, ly REAL NOT NULL, by_addr TEXT NOT NULL, by_name TEXT, updated INTEGER NOT NULL, UNIQUE(scope, a_key, b_key));
CREATE TABLE places (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, label TEXT NOT NULL, sys TEXT NOT NULL, sys_key TEXT NOT NULL, ls REAL, by_addr TEXT NOT NULL, by_name TEXT, updated INTEGER NOT NULL, UNIQUE(scope, by_addr, label));

-- Dev Corner
CREATE TABLE dev_projects (id TEXT PRIMARY KEY, by_addr TEXT NOT NULL, by_name TEXT, tribe TEXT, title TEXT NOT NULL, type TEXT NOT NULL, hl TEXT NOT NULL, descr TEXT, links TEXT, status TEXT NOT NULL, platforms TEXT, state TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX devp_state ON dev_projects(state, updated);
CREATE TABLE dev_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, created INTEGER NOT NULL);
CREATE INDEX devu_p ON dev_updates(project, created);
CREATE TABLE dev_likes (project TEXT NOT NULL, addr TEXT NOT NULL, created INTEGER, PRIMARY KEY(project, addr));
CREATE TABLE dev_follows (project TEXT NOT NULL, addr TEXT NOT NULL, created INTEGER, PRIMARY KEY(project, addr));
CREATE TABLE dev_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, by_addr TEXT NOT NULL, by_name TEXT, text TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX devc_p ON dev_comments(project, created);
CREATE TABLE dev_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, comment INTEGER, by_addr TEXT NOT NULL, why TEXT, created INTEGER NOT NULL, done INTEGER);
CREATE TABLE dev_authors (addr TEXT PRIMARY KEY, ok INTEGER NOT NULL, by TEXT, updated INTEGER);
