package main

import (
	"encoding/json"
	"io"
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
	handler("localhost", c).ServeHTTP(w, r)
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
	handler(r.Host, nil).ServeHTTP(w, r)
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
	handler("localhost", c).ServeHTTP(w, r)
	if w.Code != 502 || !strings.Contains(w.Body.String(), es.URL) {
		t.Fatal(w.Body.String())
	}
}
