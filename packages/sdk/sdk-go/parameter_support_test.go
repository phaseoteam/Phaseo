package phaseo

import (
	"fmt"
	"testing"
)

func TestCheckParameterSupportHighlightsPartialAndInvalidValues(t *testing.T) {
	model := map[string]any{"id": "openai/example", "endpoints": []any{
		map[string]any{"id": "openai:responses", "endpoint": "responses", "public_path": "/v1/responses", "routable": true, "status": "active", "provider": map[string]any{"id": "openai"}, "capabilities": map[string]any{"parameters": []any{"temperature"}, "parameter_details": map[string]any{"temperature": map[string]any{"supported": true, "minimum": 0.0, "maximum": 1.0}}}},
		map[string]any{"id": "other:responses", "endpoint": "responses", "routable": true, "status": "active", "provider": map[string]any{"id": "other"}, "capabilities": map[string]any{"parameters": []any{}}},
	}}
	report := CheckParameterSupport(model, map[string]any{"temperature": 1.5}, ParameterSupportOptions{})
	if report.OK {
		t.Fatal("expected invalid value to have no matching route")
	}
	if got := report.Parameters[0].Status; got != ParameterPartial {
		t.Fatalf("expected partial, got %s", got)
	}
	if len(report.Parameters[0].AcceptedBy) != 0 {
		t.Fatal("expected no accepting routes")
	}
}

func TestParameterSupportOptionalMetadata(t *testing.T) {
	if asMap(nil) != nil {
		t.Fatal("missing metadata should decode to nil")
	}
	for _, tc := range []struct {
		name       string
		advertised any
		want       ParameterSupportStatus
	}{
		{"missing", nil, ParameterUnknown},
		{"empty", []any{}, ParameterUnsupported},
		{"mixed", []any{nil, map[string]any{}, []any{}, "temperature"}, ParameterSupported},
	} {
		t.Run(tc.name, func(t *testing.T) {
			route := map[string]any{"routable": true, "status": "active", "capabilities": map[string]any{"parameters": tc.advertised}}
			report := CheckParameterSupport(map[string]any{"endpoints": []any{route}}, map[string]any{"temperature": 0.5}, ParameterSupportOptions{})
			if got := report.Parameters[0].Status; got != tc.want {
				t.Fatalf("got %s, want %s", got, tc.want)
			}
		})
	}
}

func BenchmarkCheckParameterSupport(b *testing.B) {
	for _, tc := range []struct {
		name           string
		routes, params int
	}{
		{"single", 1, 1}, {"multiple", 8, 6},
	} {
		b.Run(tc.name, func(b *testing.B) {
			names := []any{"temperature", "top_p", "seed", "max_tokens", "frequency_penalty", "presence_penalty"}
			values := map[string]any{}
			for _, name := range names[:tc.params] {
				values[name.(string)] = 1
			}
			routes := make([]any, tc.routes)
			for i := range routes {
				routes[i] = map[string]any{"id": fmt.Sprint(i), "routable": true, "status": "active", "provider": map[string]any{"id": "example"}, "capabilities": map[string]any{"parameters": names}}
			}
			model := map[string]any{"endpoints": routes}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if !CheckParameterSupport(model, values, ParameterSupportOptions{}).OK {
					b.Fatal("expected matching routes")
				}
			}
		})
	}
}
