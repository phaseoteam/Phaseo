import { rustRawLiteral } from "@/lib/chat/sdkExport";

export const httpExamples = [
	{
		id: "rust-reqwest",
		label: "Rust",
		category: "HTTP",
		lang: "rust",
		installCommand: "cargo add reqwest tokio",
		code: (endpointUrl: string, payloadJson: string) => `#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let payload = ${rustRawLiteral(payloadJson)};

    let api_key = std::env::var("PHASEO_API_KEY")?;
    let client = reqwest::Client::new();

    let response = client
        .post("${endpointUrl}")
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await?
        .text()
        .await?;

    println!("{}", response);
    Ok(())
}`,
	},
	{
		id: "go-net-http",
		label: "Go",
		category: "HTTP",
		lang: "go",
		code: (endpointUrl: string, payloadJson: string) => `package main

import (
    "bytes"
    "fmt"
    "io"
    "net/http"
    "os"
)

func main() {
    payload := []byte(${JSON.stringify(payloadJson)})

    req, err := http.NewRequest("POST", "${endpointUrl}", bytes.NewBuffer(payload))
    if err != nil {
        panic(err)
    }

    req.Header.Set("Authorization", "Bearer "+os.Getenv("PHASEO_API_KEY"))
    req.Header.Set("Content-Type", "application/json")

    resp, err := (&http.Client{}).Do(req)
    if err != nil {
        panic(err)
    }
    defer resp.Body.Close()

    body, _ := io.ReadAll(resp.Body)
    fmt.Println(string(body))
}`,
	},
	{
		id: "csharp-http-client",
		label: "C#",
		category: "HTTP",
		lang: "csharp",
		code: (endpointUrl: string, payloadJson: string) => `using System.Net.Http.Headers;
using System.Text;

var apiKey = Environment.GetEnvironmentVariable("PHASEO_API_KEY");

using var http = new HttpClient();
using var request = new HttpRequestMessage(HttpMethod.Post, "${endpointUrl}");
request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
request.Content = new StringContent("""
${payloadJson}
""", Encoding.UTF8, "application/json");

var response = await http.SendAsync(request);
var body = await response.Content.ReadAsStringAsync();

Console.WriteLine(body);`,
	},
	{
		id: "java-http-client",
		label: "Java",
		category: "HTTP",
		lang: "java",
		code: (endpointUrl: string, payloadJson: string) => `import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

public class Main {
    public static void main(String[] args) throws Exception {
        String apiKey = System.getenv("PHASEO_API_KEY");
        String payload = ${JSON.stringify(payloadJson)};

        HttpRequest request = HttpRequest.newBuilder()
            .uri(URI.create("${endpointUrl}"))
            .header("Authorization", "Bearer " + apiKey)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(payload))
            .build();

        HttpClient client = HttpClient.newHttpClient();
        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());

        System.out.println(response.body());
    }
}`,
	},
	{
		id: "php-curl",
		label: "PHP",
		category: "HTTP",
		lang: "php",
		code: (endpointUrl: string, payloadJson: string) => `<?php
$apiKey = getenv("PHASEO_API_KEY");
$payload = <<<'JSON'
${payloadJson}
JSON;

$ch = curl_init("${endpointUrl}");
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_HTTPHEADER => [
        "Authorization: Bearer {$apiKey}",
        "Content-Type: application/json",
    ],
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_RETURNTRANSFER => true,
]);

$response = curl_exec($ch);
if ($response === false) {
    throw new RuntimeException(curl_error($ch));
}
curl_close($ch);

echo $response . PHP_EOL;`,
	},
	{
		id: "ruby-net-http",
		label: "Ruby",
		category: "HTTP",
		lang: "ruby",
		code: (endpointUrl: string, payloadJson: string) => `require "net/http"
require "uri"

uri = URI("${endpointUrl}")
request = Net::HTTP::Post.new(uri)
request["Authorization"] = "Bearer #{ENV["PHASEO_API_KEY"]}"
request["Content-Type"] = "application/json"
request.body = <<~'JSON'
${payloadJson}
JSON

response = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == "https") do |http|
  http.request(request)
end

puts response.body`,
	},
] as const;
