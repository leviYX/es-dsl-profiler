package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProfile(t *testing.T) {
	es := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/logs-*/_search" || r.Header.Get("Authorization") != "ApiKey abc" {
			t.Error("unexpected ES request")
		}
		b, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(b), `"profile":true`) || !strings.Contains(string(b), "9007199254740993") {
			t.Error(string(b))
		}
		io.WriteString(w, `{"took":4,"hits":{"hits":["private"]},"profile":{"shards":[]}}`)
	}))
	defer es.Close()
	body, _ := json.Marshal(input{Address: es.URL, Auth: "key", Secret: "abc", Index: "logs-*", DSL: `{"profile":false,"query":{"term":{"id":9007199254740993}}}`})
	r := httptest.NewRequest("POST", "http://localhost/api/profile", strings.NewReader(string(body)))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	c, _ := newClient("")
	handler(webConfig{publicURL: "http://localhost"}, c).ServeHTTP(w, r)
	if w.Code != 200 || strings.Contains(w.Body.String(), "private") || !strings.Contains(w.Body.String(), "shards") {
		t.Fatal(w.Body.String())
	}
}

func TestConnection(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/test", nil)
	req, err := request(r, input{Address: "https://es.example.com", Auth: "basic", Username: "demo", Secret: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	user, pw, ok := req.BasicAuth()
	if !ok || user != "demo" || pw != "secret" || req.Method != "GET" {
		t.Fatal("invalid auth")
	}
}

func TestRejectInvalidInput(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/profile", nil)
	for _, v := range []input{
		{Address: "ftp://example.com", Auth: "key", Secret: "secret", DSL: "{}", Index: "logs"},
		{Address: "http://localhost", Auth: "none", DSL: "{}", Index: "../_cluster"},
		{Address: "http://localhost", Auth: "none", DSL: "[]", Index: "logs"},
		{Address: "http://user:pass@localhost", Auth: "none", DSL: "{}", Index: "logs"},
	} {
		if _, err := request(r, v); err == nil {
			t.Fatal("accepted invalid request")
		}
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "https://example.com")
	w := httptest.NewRecorder()
	handler(webConfig{publicURL: "http://" + r.Host}, nil).ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestDirectHTTP(t *testing.T) {
	for _, address := range []string{"192.168.0.1:9200", "http://192.168.0.1:9200/"} {
		for _, auth := range []string{"basic", "key", "none"} {
			req, err := request(httptest.NewRequest("POST", "/api/profile", nil), input{Address: address, Auth: auth, Username: "demo", Secret: "abc", Index: "logs", DSL: "{}"})
			if err != nil {
				t.Fatal(err)
			}
			if req.URL.Scheme != "http" || req.URL.Host != "192.168.0.1:9200" || req.URL.Path != "/logs/_search" || (req.Header.Get("Authorization") != "") != (auth != "none") {
				t.Fatal("invalid direct HTTP request")
			}
		}
	}
}

func TestProtocolMismatch(t *testing.T) {
	es := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected downgrade") }))
	defer es.Close()
	body, _ := json.Marshal(input{Address: strings.Replace(es.URL, "http:", "https:", 1), Auth: "none"})
	r := httptest.NewRequest("POST", "http://localhost/api/test", strings.NewReader(string(body)))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	c, _ := newClient("")
	handler(webConfig{publicURL: "http://localhost"}, c).ServeHTTP(w, r)
	if w.Code != 502 || !strings.Contains(w.Body.String(), es.URL) {
		t.Fatal(w.Body.String())
	}
}

func TestSharedAccessPolicy(t *testing.T) {
	for _, tc := range []struct {
		cfg   webConfig
		ip    string
		valid bool
	}{
		{webConfig{}, "127.0.0.1", true},
		{webConfig{}, "::1", true},
		{webConfig{}, "0.0.0.0", false},
		{webConfig{}, "192.168.1.10", false},
		{webConfig{anonymous: true}, "0.0.0.0", true},
		{webConfig{password: "test", user: "admin"}, "::", true},
		{webConfig{anonymous: true, password: "test", user: "admin"}, "::", false},
		{webConfig{publicURL: "https://example.com/app", anonymous: true}, "127.0.0.1", false},
		{webConfig{publicURL: "https://example.com"}, "127.0.0.1", false},
	} {
		if (tc.cfg.validate(net.ParseIP(tc.ip)) == nil) != tc.valid {
			t.Errorf("unexpected policy for %s", tc.ip)
		}
	}
}

func TestWebAccess(t *testing.T) {
	es := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("web credentials sent to ES")
		}
		io.WriteString(w, `{"cluster_name":"test","version":{"number":"8.16.1"}}`)
	}))
	defer es.Close()
	client, _ := newClient("")
	h := handler(webConfig{user: "team", password: "test", publicURL: "https://profile.example.org"}, client)
	for _, tc := range []struct {
		host, origin, password string
		status                 int
	}{
		{"192.168.1.10:9988", "", "", 401},
		{"192.168.1.10:9988", "", "wrong", 401},
		{"192.168.1.10:9988", "http://192.168.1.10:9988", "test", 200},
		{"192.168.1.10:9988", "http://other.example.org", "test", 403},
		{"192.168.1.10:8765", "", "test", 403},
		{"untrusted.example.org:9988", "", "test", 403},
		{"profile.example.org", "https://profile.example.org", "test", 200},
		{"profile.example.org", "http://profile.example.org", "test", 403},
	} {
		body, _ := json.Marshal(input{Address: es.URL, Auth: "none"})
		r := httptest.NewRequest("POST", "http://"+tc.host+"/api/test", bytes.NewReader(body))
		r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.ParseIP("192.168.1.10"), Port: 9988}))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", tc.origin)
		if tc.password != "" {
			r.SetBasicAuth("team", tc.password)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Errorf("host %s origin %s: got %d, want %d", tc.host, tc.origin, w.Code, tc.status)
		}
	}
}

func TestWebTLS(t *testing.T) {
	s := httptest.NewTLSServer(handler(webConfig{user: "team", password: "test"}, nil))
	defer s.Close()
	for _, path := range []string{"/", "/app.js", "/profile.js"} {
		for _, want := range []int{401, 200} {
			req, _ := http.NewRequest("GET", s.URL+path, nil)
			if want == 200 {
				req.SetBasicAuth("team", "test")
			}
			res, err := s.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if res.StatusCode != want {
				t.Fatalf("%s: got %d, want %d", path, res.StatusCode, want)
			}
		}
	}
}
