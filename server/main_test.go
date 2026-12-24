package main

import (
	"encoding/json"
	"os"
	"sort"
	"testing"
)

/* ---- shared merge fixtures (A6): parity with the TS client ---- */

type mergeFixtures struct {
	TextCrdt []struct {
		Name         string        `json:"name"`
		A            []crdtElement `json:"a"`
		B            []crdtElement `json:"b"`
		ExpectedText string        `json:"expectedText"`
	} `json:"textCrdt"`
	TagSets []struct {
		Name            string             `json:"name"`
		Server          map[string]tagClock `json:"server"`
		Client          map[string]tagClock `json:"client"`
		ExpectedMembers []string           `json:"expectedMembers"`
	} `json:"tagSets"`
}

func loadFixtures(t *testing.T) mergeFixtures {
	t.Helper()
	raw, err := os.ReadFile("testdata/merge_fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var f mergeFixtures
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSharedTextCrdtFixtures(t *testing.T) {
	for _, c := range loadFixtures(t).TextCrdt {
		got := crdtText(mergeCrdt(c.A, c.B))
		if got != c.ExpectedText {
			t.Errorf("%s: a⊔b = %q, want %q", c.Name, got, c.ExpectedText)
		}
		// Merges must be commutative.
		if rev := crdtText(mergeCrdt(c.B, c.A)); rev != got {
			t.Errorf("%s: merge is not commutative (%q vs %q)", c.Name, got, rev)
		}
	}
}

func TestSharedTagSetFixtures(t *testing.T) {
	for _, c := range loadFixtures(t).TagSets {
		_, members := mergeTagSets(c.Server, c.Client)
		sort.Strings(members)
		want := append([]string{}, c.ExpectedMembers...)
		sort.Strings(want)
		if len(members) != len(want) {
			t.Errorf("%s: members %v, want %v", c.Name, members, want)
			continue
		}
		for i := range members {
			if members[i] != want[i] {
				t.Errorf("%s: members %v, want %v", c.Name, members, want)
				break
			}
		}
	}
}

/* ---- range parser ---- */

func TestParseByteRange(t *testing.T) {
	cases := []struct {
		header               string
		size, start, end     int64
		ok                   bool
		wantErr              bool
	}{
		{"bytes=0-99", 1000, 0, 99, true, false},
		{"bytes=100-", 1000, 100, 999, true, false},
		{"bytes=-100", 1000, 900, 999, true, false},
		{"bytes=-2000", 1000, 0, 999, true, false},
		{"bytes=0-5000", 1000, 0, 999, true, false},
		{"bytes=1000-", 1000, 0, 0, false, true}, // past the end: 416
		{"", 1000, 0, 0, false, false},
		{"bytes=5-3", 1000, 0, 0, false, false},   // malformed: full object
		{"bytes=0-1,5-9", 1000, 0, 0, false, false}, // multi-range unsupported
		{"units=0-1", 1000, 0, 0, false, false},
	}
	for _, c := range cases {
		start, end, ok, err := parseByteRange(c.header, c.size)
		if (err != nil) != c.wantErr || ok != c.ok || (ok && (start != c.start || end != c.end)) {
			t.Errorf("parseByteRange(%q, %d) = (%d, %d, %v, %v), want (%d, %d, %v, err=%v)",
				c.header, c.size, start, end, ok, err, c.start, c.end, c.ok, c.wantErr)
		}
	}
}

/* ---- change validation (C01) ---- */

func TestValidateChange(t *testing.T) {
	ok := func(c change) {
		t.Helper()
		if msg := validateChange(c); msg != "" {
			t.Errorf("expected valid, got %q for %+v", msg, c)
		}
	}
	bad := func(c change) {
		t.Helper()
		if msg := validateChange(c); msg == "" {
			t.Errorf("expected invalid: %+v", c)
		}
	}
	task := `{"id":"k1","projectId":"p1","title":"t","status":"backlog","priority":"none",` +
		`"tagIds":[],"sortOrder":"a","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}`
	ok(change{Table: "tasks", Op: "put", Key: "k1", Data: []byte(task)})
	bad(change{Table: "tasks", Op: "put", Key: "OTHER", Data: []byte(task)})   // identity mismatch
	bad(change{Table: "nope", Op: "put", Key: "k1", Data: []byte(task)})       // unknown table
	bad(change{Table: "tasks", Op: "put", Key: "k1", Data: []byte(`{"id":"k1"}`)}) // missing fields
	bad(change{Table: "tasks", Op: "put", Key: "k1", Data: []byte(`[1,2]`)})   // not an object
	bad(change{Table: "tasks", Op: "delete", Key: ""})                          // empty key
	ok(change{Table: "tasks", Op: "delete", Key: "k1", OpID: "abc-123"})
	bad(change{Table: "tasks", Op: "delete", Key: "k1", OpID: "bad opid!"})
	ok(change{Table: "settings", Op: "put", Key: "app", Data: []byte(`{"key":"app","value":{}}`)})
	bad(change{Table: "settings", Op: "put", Key: "app", Data: []byte(`{"key":"other","value":{}}`)})

	pausedTask := `{"id":"k2","projectId":"p1","title":"t","status":"backlog","priority":"none",` +
		`"tagIds":[],"sortOrder":"a","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z",` +
		`"recurrence":{"freq":"daily","interval":1},"recurrencePausedUntil":"2026-02-01"}`
	ok(change{Table: "tasks", Op: "put", Key: "k2", Data: []byte(pausedTask)})
	bad(change{Table: "tasks", Op: "put", Key: "k2",
		Data: []byte(`{"id":"k2","projectId":"p1","title":"t","status":"backlog","priority":"none",` +
			`"tagIds":[],"sortOrder":"a","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z",` +
			`"recurrencePausedUntil":42}`)}) // wrong type

	comment := `{"id":"c1","taskId":"k1","projectId":"p1","authorId":"u1","authorName":"stephen",` +
		`"text":"hello","createdAt":"2026-01-01T00:00:00.000Z"}`
	ok(change{Table: "comments", Op: "put", Key: "c1", Data: []byte(comment)})
	bad(change{Table: "comments", Op: "put", Key: "c1",
		Data: []byte(`{"id":"c1","taskId":"","projectId":"p1","text":"x","createdAt":"2026-01-01T00:00:00.000Z"}`)}) // empty parent
	bad(change{Table: "comments", Op: "put", Key: "c1",
		Data: []byte(`{"id":"c1","taskId":"k1","projectId":"p1","text":"x","createdAt":"nope"}`)}) // bad date
	bad(change{Table: "comments", Op: "put", Key: "c1",
		Data: []byte(`{"id":"c1","taskId":"k1","projectId":"p1","createdAt":"2026-01-01T00:00:00.000Z"}`)}) // missing text
	attachment := `{"id":"a1","taskId":"k1","projectId":"p1","name":"f.txt","mimeType":"text/plain",` +
		`"size":3,"storageKey":"deadbeef","createdAt":"2026-01-01T00:00:00.000Z"`
	ok(change{Table: "attachments", Op: "put", Key: "a1", Data: []byte(attachment + `}`)})
	ok(change{Table: "attachments", Op: "put", Key: "a1", Data: []byte(attachment + `,"commentId":"c1"}`)})
	bad(change{Table: "attachments", Op: "put", Key: "a1", Data: []byte(attachment + `,"commentId":""}`)}) // empty ref
}

/* ---- misc ---- */

func TestParseSize(t *testing.T) {
	cases := map[string]int64{
		"": 0, "0": 0, "junk": 0,
		"100": 100, "10kb": 10 << 10, "200mb": 200 << 20, "2gb": 2 << 30,
	}
	for in, want := range cases {
		if got := parseSize(in); got != want {
			t.Errorf("parseSize(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestInlineSafeMime(t *testing.T) {
	for mime, want := range map[string]bool{
		"image/png": true, "video/mp4": true, "audio/mpeg": true,
		"image/svg+xml": false, "text/html": false, "application/pdf": false,
		"application/octet-stream": false,
	} {
		if got := inlineSafeMime(mime); got != want {
			t.Errorf("inlineSafeMime(%q) = %v, want %v", mime, got, want)
		}
	}
}
