package usecase

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/redis/go-redis/v9"
)

const (
	redisCLIMaxLine   = 8 * 1024
	redisCLIMaxOutput = 64 * 1024
)

// RedisCLIResult is one command's result, formatted the way redis-cli would print it.
type RedisCLIResult struct {
	Output string `json:"output"`
	// set when the command was SELECT: the whole session moved to this database, so the other views reload
	SwitchedDB *int `json:"switched_db,omitempty"`
}

// RedisCommand runs one redis-cli-style command line on the session's connection (the top-level one, or a cluster
// node's, opened by RedisOpenNode — both are just "the Redis this sid talks to"): parsed the same way redis-cli parses
// its own input, sent as-is, nothing held back. A command Redis itself refuses (wrong arity, unknown command,
// WRONGTYPE…) is not a Go error: it is handed back as "(error) …" output, exactly as typing it into redis-cli would
// show, because refusing it here would make the CLI unable to show what redis-cli itself shows for the same input.
func (s *ServerService) RedisCommand(sid, line string) (RedisCLIResult, error) {
	if len(line) > redisCLIMaxLine {
		return RedisCLIResult{}, errors.New("that command is too long")
	}
	cl, err := s.redisOf(sid)
	if err != nil {
		return RedisCLIResult{}, err
	}
	args, err := splitCLILine(line)
	if err != nil {
		return RedisCLIResult{}, err
	}
	if len(args) == 0 {
		return RedisCLIResult{}, errors.New("enter a command")
	}
	switch cmd := strings.ToUpper(args[0]); {
	case cmd == "SELECT":
		if len(args) != 2 {
			return RedisCLIResult{Output: "(error) ERR wrong number of arguments for 'select' command"}, nil
		}
		db, err := strconv.Atoi(args[1])
		if err != nil {
			return RedisCLIResult{Output: "(error) ERR value is not an integer or out of range"}, nil
		}
		if _, err := s.RedisSelectDB(sid, db); err != nil {
			return RedisCLIResult{Output: "(error) " + err.Error()}, nil
		}
		return RedisCLIResult{Output: fmt.Sprintf("OK (this tab now uses database %d)", db), SwitchedDB: &db}, nil
	case redisCLIRefused(cmd) != "":
		return RedisCLIResult{Output: fmt.Sprintf("(error) %s is not run here: %s", cmd, redisCLIRefused(cmd))}, nil
	}
	argv := make([]any, len(args))
	for i, a := range args {
		argv[i] = a
	}
	ctx, cancel := context.WithTimeout(context.Background(), serverTimeout)
	defer cancel()
	res, err := cl.Do(ctx, argv...).Result()
	if err != nil {
		if errors.Is(err, redis.Nil) {
			return RedisCLIResult{Output: "(nil)"}, nil
		}
		return RedisCLIResult{Output: "(error) " + err.Error()}, nil
	}
	out := formatRedisCLI(res, 0)
	if len(out) > redisCLIMaxOutput {
		out = out[:redisCLIMaxOutput] + "\n… (truncated)"
	}
	return RedisCLIResult{Output: out}, nil
}

// splitCLILine tokenizes a command line the way redis-cli does: whitespace-separated, with "double" or 'single' quotes
// grouping a token that itself contains spaces. An unterminated quote is refused rather than silently merged with
// whatever came after it.
func splitCLILine(line string) ([]string, error) {
	var args []string
	var cur strings.Builder
	inArg := false
	var quote rune
	for _, r := range line {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				cur.WriteRune(r)
			}
		case r == '"' || r == '\'':
			quote = r
			inArg = true
		case r == ' ' || r == '\t':
			if inArg {
				args = append(args, cur.String())
				cur.Reset()
				inArg = false
			}
		default:
			cur.WriteRune(r)
			inArg = true
		}
	}
	if quote != 0 {
		return nil, errors.New("that command has an unterminated quote")
	}
	if inArg {
		args = append(args, cur.String())
	}
	return args, nil
}

// formatRedisCLI turns one reply value into redis-cli-style text. depth is how many arrays deep the value already is,
// so a nested array's own lines indent under the "N) " of the element that holds it.
func formatRedisCLI(v any, depth int) string {
	switch x := v.(type) {
	case nil:
		return "(nil)"
	case int64:
		return fmt.Sprintf("(integer) %d", x)
	case string:
		return x
	case []byte:
		return string(x)
	case bool:
		if x {
			return "(integer) 1"
		}
		return "(integer) 0"
	case float64:
		return strconv.FormatFloat(x, 'g', -1, 64)
	case []any:
		if len(x) == 0 {
			return "(empty array)"
		}
		var b strings.Builder
		for i, e := range x {
			if i > 0 {
				b.WriteByte('\n')
			}
			if depth > 0 {
				b.WriteString(strings.Repeat("   ", depth))
			}
			fmt.Fprintf(&b, "%d) %s", i+1, formatRedisCLI(e, depth+1))
		}
		return b.String()
	default:
		return fmt.Sprintf("%v", x)
	}
}
