package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

const DefaultSessionTTL = 30 * 24 * time.Hour

// Config 保存服务端启动配置，全部支持 OWLAND_* 环境变量覆盖。
type Config struct {
	Addr         string
	DBPath       string
	DataDir      string
	WebDir       string
	SessionTTL   time.Duration
	CookieName   string
	CookieSecure bool
	BcryptCost   int
}

// Default 返回开箱即用的本地默认配置（监听 :18947）。
func Default() Config {
	return Config{
		Addr:         ":18947",
		DBPath:       "./server/owland.db",
		DataDir:      "./data",
		WebDir:       "./dist",
		SessionTTL:   DefaultSessionTTL,
		CookieName:   "owland_session",
		CookieSecure: false,
		BcryptCost:   12,
	}
}

// Load 加载默认配置并应用环境变量覆盖。
func Load() Config {
	cfg := Default()
	if v := strings.TrimSpace(os.Getenv("OWLAND_ADDR")); v != "" {
		cfg.Addr = v
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_DB_PATH")); v != "" {
		cfg.DBPath = v
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_DATA_DIR")); v != "" {
		cfg.DataDir = v
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_WEB_DIR")); v != "" {
		cfg.WebDir = v
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_COOKIE_NAME")); v != "" {
		cfg.CookieName = v
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_COOKIE_SECURE")); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			cfg.CookieSecure = b
		}
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_SESSION_TTL_HOURS")); v != "" {
		if h, err := strconv.Atoi(v); err == nil && h > 0 {
			cfg.SessionTTL = time.Duration(h) * time.Hour
		}
	}
	if v := strings.TrimSpace(os.Getenv("OWLAND_BCRYPT_COST")); v != "" {
		if c, err := strconv.Atoi(v); err == nil && c >= 4 && c <= 16 {
			cfg.BcryptCost = c
		}
	}
	return cfg
}
