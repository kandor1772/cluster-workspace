package main

import (
	"net/http/httptest"
	"testing"
)

func TestService(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/healthz", 200},
		{"POST", "/healthz", 405},
		{"GET", "/", 404},
		{"GET", "/debug/vars", 404},
	} {
		w := httptest.NewRecorder()
		routes().ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.status {
			t.Errorf("%s %s got %d, want %d", tc.method, tc.path, w.Code, tc.status)
		}
		if tc.status == 200 && w.Body.String() != "ready "+revision+"\n" {
			t.Errorf("unexpected response %q", w.Body.String())
		}
	}
}
