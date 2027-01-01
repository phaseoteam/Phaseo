package phaseoagent

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

type streamFixture string

func (body streamFixture) RoundTrip(req *http.Request) (*http.Response, error) {
	req.Body.Close()
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
}

func fixtureClient(body string) *GatewayAgentClient {
	return &GatewayAgentClient{apiKey: "test", baseURL: "https://example.invalid", httpClient: &http.Client{Transport: streamFixture(body)}}
}

func BenchmarkGatewayStream(b *testing.B) {
	for _, n := range []int{1, 256} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			client := fixtureClient(strings.Repeat("data: "+`{"type":"response.output_text.delta","delta":"hi"}`+"\n\n", n) + "data: [DONE]\n")
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				count := 0
				for event := range client.Stream(context.Background(), ModelRequest{}) {
					if event.Err != nil {
						b.Fatal(event.Err)
					}
					count++
				}
				if count != n {
					b.Fatalf("got %d events, want %d", count, n)
				}
			}
		})
	}
}

func TestGatewayStreamScannerGrowth(t *testing.T) {
	long := strings.Repeat("x", 70<<10)
	client := fixtureClient(": ping\ndata: invalid\n data: \u2003" + `{"text":"first"}` + "\n\ndata: [DONE]\ndata: " + `{"delta":"` + long + `"}` + "\r\n")
	var events []ModelStreamEvent
	for event := range client.Stream(context.Background(), ModelRequest{}) {
		if event.Err != nil {
			t.Fatal(event.Err)
		}
		events = append(events, event)
	}
	if len(events) != 2 || events[0].Delta != "first" || events[1].Delta != long {
		t.Fatal("unexpected stream after scanner growth")
	}
}

func TestStreamAdapterFallbackText(t *testing.T) {
	body := "data: " + `{"type":"response.output_text.delta","delta":"caf\u00e9"}` + "\n\n" +
		"data: " + `{"type":"response.reasoning.delta","delta":"skip"}` + "\n\n"
	client := fixtureClient(strings.Repeat(body, 1024) + "data: [DONE]\n\n")
	response, err := (streamClientAdapter{client: client}).Generate(context.Background(), ModelRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if response.Message.Role != "assistant" || response.Message.Content != strings.Repeat("caf\u00e9", 1024) {
		t.Fatal("unexpected fallback message")
	}
}
