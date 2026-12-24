// A stateless canary for checking a rollout without any application data.
package main

import (
	"fmt"
	"log"
	"net/http"
	"time"
)

var revision = "development"

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		fmt.Fprintln(w, "ready", revision)
	})
	return mux
}

func main() {
	server := &http.Server{
		Addr: ":8080", Handler: routes(), ReadHeaderTimeout: 3 * time.Second,
		ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 15 * time.Second,
		MaxHeaderBytes: 8192,
	}
	log.Fatal(server.ListenAndServe())
}
