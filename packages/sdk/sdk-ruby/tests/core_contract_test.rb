require "socket"
require_relative "../lib/gen/client"

responses = [
  "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
  "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Request-Id: req/1\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
  "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
  "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 2\r\nX-Request-Id: req-2\r\nContent-Type: application/json\r\nContent-Length: 34\r\nConnection: close\r\n\r\n{\"error\":{\"code\":\"rate_limit\"}}"
]

server = TCPServer.new("127.0.0.1", 0)
requests = []
server_thread = Thread.new do
  responses.each do |raw_response|
    socket = server.accept
    request = +""
    while (line = socket.gets)
      request << line
      break if line == "\r\n"
    end
    content_length = request[/Content-Length:\s*(\d+)/i, 1].to_i
    request << socket.read(content_length) if content_length.positive?
    requests << request
    socket.write(raw_response)
    socket.close
  end
ensure
  server.close
end

events = []
client = Phaseo::Gen::Client.new(
  base_url: "http://127.0.0.1:#{server.addr[1]}",
  max_retries: 1,
  on_request: ->(**event) { events << [:request, event] },
  on_response: ->(**event) { events << [:response, event] },
  on_retry: ->(**event) { events << [:retry, event] }
)

response = client.request_with_response(method: "GET", path: "/safe")
raise "missing response metadata" unless response.status_code == 200 && response.request_id == "req/1"
raise "missing trace URL" unless response.trace_url == "https://phaseo.app/settings/usage/logs/requests/req%2F1"
raise "missing parsed body" unless response.body == { "ok" => true }
raise "hooks did not run" unless events.count { |type, _| type == :request } == 2 && events.count { |type, _| type == :retry } == 1

begin
  client.request_with_response(
    method: "POST",
    path: "/write",
    body: { value: 1 },
    options: { max_retries: 3, idempotency_key: "idem-1" }
  )
  raise "POST should have failed"
rescue Phaseo::Gen::RequestError => error
  raise "unsafe POST was retried" unless error.status_code == 503
end

begin
  client.request_with_response(method: "GET", path: "/error", options: { max_retries: 0 })
  raise "request should have failed"
rescue Phaseo::Gen::RequestError => error
  raise "missing error code" unless error.code == "rate_limit"
  raise "missing request ID" unless error.request_id == "req-2"
  raise "missing retry-after" unless error.retry_after == "2"
end

server_thread.join
raise "missing idempotency header" unless requests[2].downcase.include?("idempotency-key: idem-1")

network_attempts = 0
network_retries = 0
fake_http = Object.new
fake_http.define_singleton_method(:request) do |_request|
  network_attempts += 1
  raise Net::ReadTimeout.new("timeout") if network_attempts == 1

  response = Net::HTTPOK.new("1.1", "200", "OK")
  response.instance_variable_set(:@read, true)
  response.instance_variable_set(:@body, "{}")
  response
end
network_client = Phaseo::Gen::Client.new(
  base_url: "http://example.test",
  max_retries: 1,
  on_retry: ->(**) { network_retries += 1 }
)
network_client.define_singleton_method(:build_request) do |**|
  [fake_http, Net::HTTP::Get.new(URI("http://example.test/safe"))]
end
network_client.request_with_response(method: "GET", path: "/safe")
raise "transport error was not retried" unless network_attempts == 2 && network_retries == 1

begin
  client.request_with_response(method: "GET", path: "/invalid", options: { max_retries: -1 })
  raise "negative retries should fail"
rescue ArgumentError
  nil
end

require_relative "../lib/index"

speech = PhaseoSdk::Phaseo.new(api_key: "test", enable_deprecation_warnings: false)
fixture = "ID3\x00\xff\x80".b
problem = '{"error":{"code":"invalid_voice"}}'
http = Object.new
responses = [
  [Net::HTTPOK.new("1.1", "200", "OK"), "audio/mpeg", fixture],
  [Net::HTTPOK.new("1.1", "200", "OK"), "application/json; charset=utf-8", '{"audio":"example"}'],
  [Net::HTTPBadRequest.new("1.1", "400", "Bad Request"), "application/json", problem]
]
http.define_singleton_method(:request) do |req|
  raise "unexpected path" unless req.path.end_with?("/audio/speech")
  response, type, data = responses.shift
  response["Content-Type"] = type
  response.instance_variable_set(:@read, true)
  response.instance_variable_set(:@body, data)
  response
end
speech.raw_client.define_singleton_method(:build_request) do |**args|
  [http, Net::HTTP::Post.new(args.fetch(:path))]
end
audio = speech.create_speech({})
raise "speech bytes changed" unless audio == fixture && audio.encoding == Encoding::BINARY
raise "JSON success changed" unless speech.generate_speech({}) == { "audio" => "example" }
begin
  speech.create_speech({})
  raise "expected speech error"
rescue Phaseo::Gen::RequestError => error
  raise unless error.status_code == 400 && error.code == "invalid_voice" && error.response_body == problem
end


puts "ruby core contract tests ok"
