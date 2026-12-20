package httpapi

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// NewSPAHandler 托管 dist/ 静态构建产物，并为所有非 /api/ 客户端路由回退至 index.html。
func NewSPAHandler(webDir string) http.Handler {
	cleanRoot := filepath.Clean(webDir)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			WriteError(w, http.StatusNotFound, "not_found", "API 端点不存在")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			WriteError(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的请求方法")
			return
		}

		// 严格清洗路径防止目录穿越
		reqPath := path.Clean("/" + r.URL.Path)
		relPath := strings.TrimPrefix(reqPath, "/")
		fullPath := filepath.Join(cleanRoot, filepath.FromSlash(relPath))

		// 确认仍在 webDir 目录内部
		if rel, err := filepath.Rel(cleanRoot, fullPath); err != nil || strings.HasPrefix(rel, "..") {
			WriteError(w, http.StatusBadRequest, "invalid_path", "非法路径")
			return
		}

		if relPath != "" {
			if st, err := os.Stat(fullPath); err == nil && !st.IsDir() {
				if strings.HasPrefix(reqPath, "/assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				http.ServeFile(w, r, fullPath)
				return
			}
		}

		indexPath := filepath.Join(cleanRoot, "index.html")
		if st, err := os.Stat(indexPath); err != nil || st.IsDir() {
			WriteError(w, http.StatusNotFound, "frontend_not_built", "前端静态资源尚未构建，请先运行 npm run build")
			return
		}

		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, indexPath)
	})
}
