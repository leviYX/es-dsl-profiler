package main

import (
	"bytes"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

//go:embed web/index.html web/profile.js web/app.js
var assets embed.FS

type input struct {
	Address, Auth, Username, Secret, Index, DSL string
}

var indexPattern = regexp.MustCompile(`^[a-z0-9_.*+-][a-z0-9_.*+-]*(,[a-z0-9_.*+-]+)*$`)

func request(r *http.Request, in input) (*http.Request, error) {
	address := strings.TrimSpace(in.Address)
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("请输入集群根地址，例如 192.168.1.10:9200 或 https://es.example.com:9200")
	}
	method := http.MethodGet
	var payload []byte
	if r.URL.Path == "/api/profile" {
		if !indexPattern.MatchString(in.Index) || in.Index == "." || in.Index == ".." || strings.HasPrefix(in.Index, "_") {
			return nil, errors.New("请输入索引名、别名或索引模式")
		}
		var body map[string]json.RawMessage
		if json.Unmarshal([]byte(in.DSL), &body) != nil || body == nil {
			return nil, errors.New("DSL 必须是 JSON 对象")
		}
		body["profile"] = json.RawMessage("true")
		payload, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
		method = http.MethodPost
		u.Path = "/" + in.Index + "/_search"
		u.RawQuery = "filter_path=took,timed_out,_shards,profile,error,status"
	}
	req, err := http.NewRequestWithContext(r.Context(), method, u.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("无效的 ES 地址")
	}
	req.Header.Set("Content-Type", "application/json")
	switch in.Auth {
	case "basic", "key":
		if in.Secret == "" || strings.ContainsAny(in.Secret, "\r\n") {
			return nil, errors.New("请填写有效的密码或 API Key")
		}
		if in.Auth == "basic" {
			if in.Username == "" {
				return nil, errors.New("请填写用户名")
			}
			req.SetBasicAuth(in.Username, in.Secret)
		} else {
			req.Header.Set("Authorization", "ApiKey "+strings.TrimSpace(in.Secret))
		}
	case "none":
	default:
		return nil, errors.New("请选择认证方式")
	}
	return req, nil
}

type webConfig struct {
	publicURL string
	user      string
	password  string
	anonymous bool
}

func (cfg webConfig) validate(ip net.IP) error {
	if cfg.publicURL != "" {
		u, err := url.Parse(cfg.publicURL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || cfg.publicURL != u.Scheme+"://"+u.Host {
			return errors.New("-public-url 应为浏览器使用的完整源地址，例如 https://profiler.example.com")
		}
	}
	if cfg.password != "" && (cfg.user == "" || strings.Contains(cfg.user, ":") || cfg.anonymous) {
		return errors.New("请设置有效的 -user，且不要同时设置密码和 -allow-anonymous")
	}
	if (!ip.IsLoopback() || cfg.publicURL != "") && cfg.password == "" && !cfg.anonymous {
		return errors.New("内网监听请先设置 PROFILER_PASSWORD 环境变量。仅在受控网络或已有访问控制时使用 -allow-anonymous")
	}
	return nil
}

// For wildcard binds, the accepted connection identifies the actual destination IP.
// Never use a client-supplied Host or forwarded header as the sole trust boundary.
func (cfg webConfig) origin(r *http.Request) string {
	if _, authority, ok := strings.Cut(cfg.publicURL, "://"); ok && strings.EqualFold(r.Host, authority) {
		return cfg.publicURL
	}
	local, ok := r.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr)
	if !ok {
		return ""
	}
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = strings.Trim(r.Host, "[]")
		port = "80"
		if r.TLS != nil {
			port = "443"
		}
	}
	if port != strconv.Itoa(local.Port) {
		return ""
	}
	if !local.IP.Equal(net.ParseIP(host)) && !(local.IP.IsLoopback() && strings.EqualFold(host, "localhost")) {
		return ""
	}
	if r.TLS != nil {
		return "https://" + r.Host
	}
	return "http://" + r.Host
}

func handler(cfg webConfig, client *http.Client) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		expected := cfg.origin(r)
		if expected == "" {
			http.Error(w, "无效主机", 403)
			return
		}
		if cfg.password != "" {
			user, password, ok := r.BasicAuth()
			if !ok || subtle.ConstantTimeCompare([]byte(password), []byte(cfg.password)) != 1 || user != cfg.user {
				w.Header().Set("WWW-Authenticate", `Basic realm="ES DSL Profiler", charset="UTF-8"`)
				http.Error(w, "请使用分析工具的账号和密码登录", http.StatusUnauthorized)
				return
			}
		}
		switch r.URL.Path {
		case "/", "/app.js", "/profile.js":
			name := "web" + r.URL.Path
			if r.URL.Path == "/" {
				name += "index.html"
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
			} else {
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			}
			data, _ := assets.ReadFile(name)
			w.Write(data)
			return
		case "/api/test", "/api/profile":
		default:
			http.NotFound(w, r)
			return
		}
		origin := r.Header.Get("Origin")
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || origin != "" && origin != expected {
			http.Error(w, "拒绝跨站或非 JSON 请求", 403)
			return
		}
		var in input
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&in) != nil {
			http.Error(w, "请求无效或超出 4 MiB", 400)
			return
		}
		req, err := request(r, in)
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		res, err := client.Do(req)
		if err != nil {
			if errors.Is(err, http.ErrSchemeMismatch) {
				http.Error(w, "该端口使用 HTTP。请将地址改为 http://"+req.URL.Host+" 后重试，无需证书。HTTP 连接不加密。", 502)
			} else {
				http.Error(w, "连接失败。"+err.Error(), 502)
			}
			return
		}
		defer res.Body.Close()
		const limit = 32 << 20
		raw, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
		if err != nil || len(raw) > limit {
			http.Error(w, "响应读取失败或超过 32 MiB，请缩小查询范围", 502)
			return
		}
		var obj map[string]json.RawMessage
		if json.Unmarshal(raw, &obj) != nil || obj == nil {
			http.Error(w, fmt.Sprintf("ES 返回 HTTP %d，请确认地址和认证方式", res.StatusCode), 502)
			return
		}
		if res.StatusCode != 200 {
			var info struct{ Reason string }
			json.Unmarshal(obj["error"], &info)
			http.Error(w, fmt.Sprintf("ES HTTP %d %s", res.StatusCode, info.Reason), 502)
			return
		}
		if r.URL.Path == "/api/test" {
			if obj["version"] == nil || obj["cluster_name"] == nil {
				http.Error(w, "无法识别 ES 集群", 502)
				return
			}
			obj = map[string]json.RawMessage{"version": obj["version"], "cluster_name": obj["cluster_name"]}
		} else {
			obj = map[string]json.RawMessage{"took": obj["took"], "timed_out": obj["timed_out"], "_shards": obj["_shards"], "profile": obj["profile"]}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(obj)
	})
}

func newClient(ca string) (*http.Client, error) {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	if ca != "" {
		pem, err := os.ReadFile(ca)
		if err != nil {
			return nil, err
		}
		roots, err := x509.SystemCertPool()
		if err != nil {
			return nil, err
		}
		if !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("invalid CA PEM")
		}
		tr.TLSClientConfig = &tls.Config{RootCAs: roots}
	}
	return &http.Client{Transport: tr, Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, nil
}

func main() {
	host := flag.String("host", "127.0.0.1", "listen IP or hostname (0.0.0.0 for all IPv4 interfaces)")
	port := flag.Int("port", 8765, "web server port")
	ca := flag.String("ca", "", "additional trusted ES CA (PEM)")
	public := flag.String("public-url", "", "additional trusted browser origin for DNS or reverse proxy")
	user := flag.String("user", "profiler", "web login username (password from PROFILER_PASSWORD)")
	anonymous := flag.Bool("allow-anonymous", false, "allow shared access without web login on a trusted network")
	cert := flag.String("tls-cert", "", "web server TLS certificate chain (PEM)")
	key := flag.String("tls-key", "", "web server TLS private key (PEM)")
	flag.Parse()
	if *host == "" || *port < 0 || *port > 65535 || (*cert == "") != (*key == "") {
		log.Fatal("请检查 -host、-port 和配对的 -tls-cert / -tls-key")
	}
	cfg := webConfig{publicURL: strings.TrimSuffix(*public, "/"), user: *user, password: os.Getenv("PROFILER_PASSWORD"), anonymous: *anonymous}
	client, err := newClient(*ca)
	if err != nil {
		log.Fatal(err)
	}
	network := "tcp"
	if net.ParseIP(*host).To4() != nil {
		network = "tcp4"
	}
	ln, err := net.Listen(network, net.JoinHostPort(*host, strconv.Itoa(*port)))
	if err != nil {
		log.Fatal(err)
	}
	addr := ln.Addr().(*net.TCPAddr)
	if err := cfg.validate(addr.IP); err != nil {
		ln.Close()
		log.Fatal(err)
	}
	srv := http.Server{Handler: handler(cfg, client), ReadTimeout: 15 * time.Second, WriteTimeout: 105 * time.Second, IdleTimeout: 60 * time.Second}
	scheme := "http"
	if *cert != "" {
		scheme = "https"
	}
	log.Printf("ES DSL Profiler  %s://%s", scheme, addr)
	if addr.IP.IsUnspecified() {
		log.Print("请使用服务器的实际 IP 访问。")
	}
	if cfg.publicURL != "" {
		log.Printf("额外访问地址 %s", cfg.publicURL)
	}
	if !addr.IP.IsLoopback() && cfg.password == "" {
		log.Print("警告：匿名访问已开启，请限制访问来源。")
	}
	if !addr.IP.IsLoopback() && *cert == "" {
		log.Print("警告：HTTP 传输未加密，建议配置 TLS 或使用 HTTPS 反向代理。")
	}
	if *cert != "" {
		log.Fatal(srv.ServeTLS(ln, *cert, *key))
	}
	log.Fatal(srv.Serve(ln))
}
