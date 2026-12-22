package usecase

import (
	"strings"
	"testing"
)

func TestRedisCommandRunsAStringCommand(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, "SET greeting hello"); err != nil {
		t.Fatalf("SET: %v", err)
	}
	r, err := s.RedisCommand(sid, "GET greeting")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	if r.Output != "hello" {
		t.Fatalf("got %q, want hello", r.Output)
	}
}

func TestRedisCommandFormatsAnArrayReply(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, "RPUSH mylist a b c"); err != nil {
		t.Fatalf("RPUSH: %v", err)
	}
	r, err := s.RedisCommand(sid, "LRANGE mylist 0 -1")
	if err != nil {
		t.Fatalf("LRANGE: %v", err)
	}
	if r.Output != "1) a\n2) b\n3) c" {
		t.Fatalf("got %q", r.Output)
	}
}

func TestRedisCommandFormatsNilAndInteger(t *testing.T) {
	s, sid := newRedisTestSession(t)
	r, err := s.RedisCommand(sid, "GET no-such-key")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	if r.Output != "(nil)" {
		t.Fatalf("got %q, want (nil)", r.Output)
	}
	r, err = s.RedisCommand(sid, "EXISTS no-such-key")
	if err != nil {
		t.Fatalf("EXISTS: %v", err)
	}
	if r.Output != "(integer) 0" {
		t.Fatalf("got %q, want (integer) 0", r.Output)
	}
}

func TestRedisCommandShowsAServerErrorAsOutputNotAsAnError(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, "SET str hello"); err != nil {
		t.Fatalf("SET: %v", err)
	}
	r, err := s.RedisCommand(sid, "LPUSH str x")
	if err != nil {
		t.Fatalf("RedisCommand itself must not fail on a server-side command error: %v", err)
	}
	if !strings.HasPrefix(r.Output, "(error) ") {
		t.Fatalf("got %q, want an (error) ... line", r.Output)
	}
}

func TestRedisCommandParsesQuotedArguments(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, `SET "my key" "hello world"`); err != nil {
		t.Fatalf("SET: %v", err)
	}
	r, err := s.RedisCommand(sid, `GET "my key"`)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	if r.Output != "hello world" {
		t.Fatalf("got %q, want %q", r.Output, "hello world")
	}
}

func TestRedisCommandRefusesAnUnterminatedQuote(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, `GET "unterminated`); err == nil {
		t.Fatal("expected an error for an unterminated quote")
	}
}

func TestRedisCommandRefusesAnEmptyLine(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, "   "); err == nil {
		t.Fatal("expected an error for an empty command line")
	}
}

func TestRedisCommandRefusesATooLongLine(t *testing.T) {
	s, sid := newRedisTestSession(t)
	if _, err := s.RedisCommand(sid, strings.Repeat("a", redisCLIMaxLine+1)); err == nil {
		t.Fatal("expected an error for a too-long command line")
	}
}

func TestRedisCommandRefusesWhenNotConnected(t *testing.T) {
	s := &ServerService{sessions: map[string]*serverSession{}}
	s.sessions["sid1"] = &serverSession{hostID: "x", label: "test", stop: make(chan struct{})}
	if _, err := s.RedisCommand("sid1", "PING"); err == nil {
		t.Fatal("expected an error: no Redis connection open on this session")
	}
}
