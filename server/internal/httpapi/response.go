package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

// ErrorEnvelope 定义全站统一 JSON 错误响应格式。
type ErrorEnvelope struct {
	Error   string `json:"error"`
	Message string `json:"message"`
}

// WriteJSON 输出 UTF-8 JSON 响应。
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// WriteError 输出统一错误码与可读中文提示。
func WriteError(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, ErrorEnvelope{
		Error:   code,
		Message: message,
	})
}

// DecodeJSON 限制单请求体 <= 1MB 并解码 JSON。
func DecodeJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("empty body")
	}
	defer r.Body.Close()
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(dst)
}

// DecodeJSONOptional 允许空 body（EOF 视为默认零值）。
func DecodeJSONOptional(r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	defer r.Body.Close()
	err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(dst)
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}
