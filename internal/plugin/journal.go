package plugin

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

const (
	retention = 30 * 24 * time.Hour
	maxRows   = 200000
	pageSize  = 100
)

type observationJournal struct {
	db     *sql.DB
	key    []byte
	queue  chan observation
	done   chan struct{}
	errors atomic.Uint64
}

var journal *observationJournal
var journalError bool
var dropped uint64

func (j *observationJournal) alias(client, session string) string {
	h := hmac.New(sha256.New, j.key)
	h.Write([]byte(client))
	h.Write([]byte{0})
	h.Write([]byte(session))
	return hex.EncodeToString(h.Sum(nil)[:12])
}

func journalPath() string {
	return filepath.Join(filepath.Dir(statePath), pluginID+"-sessions", "history.db")
}

func openJournal(path string) (*observationJournal, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return nil, errors.New("session directory must be private")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = f.Close(); err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	u := url.URL{Scheme: "file", Path: abs, RawQuery: "_busy_timeout=1500&_journal_mode=WAL&_synchronous=NORMAL&_secure_delete=on"}
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(2)
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, secret BLOB NOT NULL);
		INSERT OR IGNORE INTO identity VALUES (1,randomblob(32));
		CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, session TEXT NOT NULL, data BLOB NOT NULL);
		CREATE INDEX IF NOT EXISTS session_events ON events(session,id);
		CREATE INDEX IF NOT EXISTS event_time ON events(at);`)
	j := &observationJournal{db: db, queue: make(chan observation, 512), done: make(chan struct{})}
	if err == nil {
		err = db.QueryRow(`SELECT secret FROM identity WHERE id=1`).Scan(&j.key)
	}
	if err != nil || len(j.key) != 32 {
		db.Close()
		return nil, errors.New("cannot initialize session journal")
	}
	go j.writeLoop()
	return j, nil
}

// Only registration and management changes may initialize SQLite.
func initJournalLocked() {
	if journal != nil || runCtx.Err() != nil {
		return
	}
	path := journalPath()
	if _, err := os.Stat(path); os.IsNotExist(err) && !(watch.Observe.Enabled && watch.Observe.Persist) {
		return
	}
	var err error
	journal, err = openJournal(path)
	journalError = err != nil
}

func enqueueLocked(x observation) {
	if journal != nil {
		select {
		case journal.queue <- x:
			return
		default:
		}
	}
	dropped++
	delete(chains, x.Session)
}

func journalStatusLocked() map[string]any {
	var failures uint64
	if journal != nil {
		failures = journal.errors.Load()
	}
	return map[string]any{"available": journal != nil, "unavailable": journalError, "dropped": dropped, "errors": failures}
}

func (j *observationJournal) prune(now time.Time, limit int) {
	if _, err := j.db.Exec(`DELETE FROM events WHERE at < ?;
		DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)`, now.Add(-retention).UnixMilli(), limit); err != nil {
		j.errors.Add(1)
	}
}

func (j *observationJournal) writeLoop() {
	defer close(j.done)
	defer j.db.Close()
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	j.prune(time.Now(), maxRows)
	written := 0
	for {
		select {
		case now := <-tick.C:
			j.prune(now, maxRows)
		case x, ok := <-j.queue:
			if !ok {
				j.prune(time.Now(), maxRows)
				return
			}
			// A file-backed CPA credential ID can contain an email address.
			x.AuthID = j.alias("\x00credential", x.AuthID)
			data, err := json.Marshal(x)
			if err == nil {
				_, err = j.db.Exec(`INSERT INTO events(at,session,data) VALUES (?,?,?)`, x.At.UnixMilli(), x.Session, data)
			}
			if err != nil {
				j.errors.Add(1)
				continue
			}
			written++
			if written%256 == 0 {
				j.prune(time.Now(), maxRows)
			}
		}
	}
}

func historyResponse(req managementRequest) managementResponse {
	mu.Lock()
	j := journal
	targets := watch.Observe.Targets
	mu.Unlock()
	if j == nil {
		return jsonError(503, "历史库未开启或不可用")
	}
	auths := make(map[string]string, len(targets))
	for _, target := range targets {
		auths[j.alias("\x00credential", target.AuthID)] = target.AuthID
	}
	query := "SELECT id,data FROM events WHERE at >= ?"
	args := []any{time.Now().Add(-retention).UnixMilli()}
	if session := req.Query.Get("session"); session != "" {
		if _, err := hex.DecodeString(session); err != nil || len(session) != 24 {
			return jsonError(400, "无效的会话编号")
		}
		query += " AND session=?"
		args = append(args, session)
	}
	if before := req.Query.Get("before"); before != "" {
		id, err := strconv.ParseInt(before, 10, 64)
		if err != nil || id <= 0 {
			return jsonError(400, "无效的分页位置")
		}
		query += " AND id < ?"
		args = append(args, id)
	}
	for _, p := range []struct{ name, op string }{{"from", ">="}, {"until", "<"}} {
		if v := req.Query.Get(p.name); v != "" {
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				return jsonError(400, "时间须为 RFC3339 格式")
			}
			query += " AND at " + p.op + " ?"
			args = append(args, t.UnixMilli())
		}
	}
	rows, err := j.db.Query(query+" ORDER BY id DESC LIMIT ?", append(args, pageSize+1)...)
	if err != nil {
		return jsonError(500, "无法查询业务历史")
	}
	defer rows.Close()
	items := make([]observation, 0, pageSize)
	var next int64
	for rows.Next() {
		if len(items) == pageSize {
			next = items[pageSize-1].ID
			break
		}
		var id int64
		var data []byte
		var x observation
		if rows.Scan(&id, &data) != nil || json.Unmarshal(data, &x) != nil {
			return jsonError(500, "历史记录损坏")
		}
		x.ID = id
		if auth, ok := auths[x.AuthID]; ok {
			x.AuthID = auth
		}
		items = append(items, x)
	}
	if rows.Err() != nil {
		return jsonError(500, "读取业务历史失败")
	}
	return jsonResponse(200, map[string]any{"samples": items, "next": next})
}
