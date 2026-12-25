package phaseo

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/phaseoteam/Phaseo/packages/sdk/sdk-go/v3/src/gen"
)

func TestGeneratedFileDownloadPreservesJSONBytes(t *testing.T) {
	for _, body := range []string{"{\"id\":9007199254740993}\n", "", "\x00\xff"} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/files/missing/content" {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":{"code":"missing"}}`))
				return
			}
			_, _ = w.Write([]byte(body))
		}))
		client := New("test", server.URL, WithDeprecationWarnings(false))
		value, err := gen.RetrieveFileContent(client.raw, map[string]string{"file_id": "file"}, nil, nil, nil)
		_, missing := gen.RetrieveFileContent(client.raw, map[string]string{"file_id": "missing"}, nil, nil, nil)
		server.Close()
		data, ok := value.([]byte)
		if err != nil || !ok || string(data) != body {
			t.Fatalf("download = %#v, %v, want bytes %q", value, err, body)
		}
		var apiErr *gen.HTTPError
		if !errors.As(missing, &apiErr) || apiErr.StatusCode != 404 || apiErr.Code != "missing" {
			t.Fatalf("download error = %#v", missing)
		}
	}
}

func TestSpeechBytesAndError(t *testing.T) {
	fixture := []byte{'I', 'D', '3', 0, 255, 128}
	const problem = `{"error":{"code":"invalid_voice"}}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/audio/speech" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("X-Test-Error") != "" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(400)
			w.Write([]byte(problem))
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Write(fixture)
	}))
	defer server.Close()
	client := New("test", server.URL, WithDeprecationWarnings(false))
	value, err := client.CreateSpeech(context.Background(), map[string]any{})
	data, ok := value.([]byte)
	if err != nil || !ok || !bytes.Equal(data, fixture) {
		t.Fatalf("speech = %#v, %v", value, err)
	}
	_, err = gen.CreateSpeech(client.raw, nil, nil, map[string]string{"X-Test-Error": "1"}, nil)
	var apiErr *gen.HTTPError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != 400 || apiErr.Code != "invalid_voice" || string(apiErr.Body) != problem {
		t.Fatalf("speech error = %#v", err)
	}
}

func TestCancelledMutationNeverDispatched(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request", r.URL) }))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := New("test", server.URL).DeleteVideo(ctx, "video")
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestCancelReadAndRetry(t *testing.T) {
	for _, mode := range []string{"read", "retry"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempts.Add(1)
				if mode == "retry" {
					w.Header().Set("Retry-After", "30")
					w.WriteHeader(503)
					return
				}
				w.Write([]byte("{"))
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
				case <-time.After(4 * time.Second):
					t.Error("read stayed open")
				}
			}))
			defer server.Close()
			client := New("test", server.URL, WithMaxRetries(1), WithTimeout(3*time.Second), WithRequestHooks(nil, nil, func(gen.RetryEvent) { cancel() }))
			if mode == "read" {
				client.raw.HTTPClient = &http.Client{Transport: cancelOnReadTransport{cancel}}
			}
			_, err := client.GetVideo(ctx, "video")
			if !errors.Is(err, context.Canceled) || attempts.Load() != 1 {
				t.Fatalf("attempts = %d, err = %v", attempts.Load(), err)
			}
		})
	}
}

type cancelOnReadTransport struct{ cancel context.CancelFunc }

func (c cancelOnReadTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := http.DefaultTransport.RoundTrip(req)
	if err == nil {
		resp.Body = cancelOnRead{resp.Body, c.cancel}
	}
	return resp, err
}

type cancelOnRead struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (r cancelOnRead) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	r.cancel()
	return n, err
}
