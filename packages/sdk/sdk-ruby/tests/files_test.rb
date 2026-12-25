require "minitest/autorun"
require_relative "../lib/index"

class FilesTest < Minitest::Test
  def test_upload_file_returns_payload
    client = PhaseoSdk::Phaseo.new(
      api_key: "test",
      enable_deprecation_warnings: false
    )

    calls = []
    client.raw_client.define_singleton_method(:request) do |method:, path:, query: nil, headers: nil, body: nil|
      calls << [method, path, query, headers, body]
      { "id" => "file_123", "purpose" => "batch", "bytes" => 17 }
    end

    uploaded = client.upload_file(
      "purpose" => "batch",
      "file" => "data:application/json;base64,eyJ0ZXN0Ijp0cnVlfQ=="
    )

    assert_equal "file_123", uploaded["id"]
    assert_equal [["POST", "/files", nil, nil, {
      "purpose" => "batch",
      "file" => "data:application/json;base64,eyJ0ZXN0Ijp0cnVlfQ=="
    }]], calls
  end

  def test_retrieve_file_content_returns_bytes
    client = PhaseoSdk::Phaseo.new(
      api_key: "test",
      enable_deprecation_warnings: false
    )

    calls = []
    client.raw_client.define_singleton_method(:request_bytes) do |method:, path:, query: nil, headers: nil, body: nil|
      calls << [method, path, query, headers, body]
      "{\"ok\":true}\n"
    end

    content = client.retrieve_file_content("file_123")

    assert_equal "{\"ok\":true}\n", content
    assert_equal [["get", "/files/file_123/content", nil, nil, nil]], calls
  end

  def test_retrieve_file_content_surfaces_request_errors
    client = PhaseoSdk::Phaseo.new(
      api_key: "test",
      enable_deprecation_warnings: false
    )

    client.raw_client.define_singleton_method(:request_bytes) do |**_args|
      raise Phaseo::Gen::RequestError.new(
        status_code: 404,
        status_message: "Not Found",
        response_body: "{\"error\":\"not found\"}"
      )
    end

    error = assert_raises(Phaseo::Gen::RequestError) do
      client.retrieve_file_content("file_missing_123")
    end

    assert_equal 404, error.status_code
  end
end

class DownloadTransportTest < Minitest::Test
  def test_downloads_retry_and_preserve_json_bytes
    id = "folder/item?part=1 #+%"
    segment = "folder%2Fitem%3Fpart%3D1%20%23%2B%25"
    bytes = "{ \"value\": 1 }\r\n".b
    events = []
    paths = []
    transport = Phaseo::Gen::Client.new(
      base_url: "https://example.invalid/v1", max_retries: 1,
      on_request: ->(**e) { events << [:request, e[:attempt]] },
      on_retry: ->(**e) { events << [:retry, e[:attempt]] },
      on_response: ->(**e) { events << [:response, e[:attempt]] }
    )
    sdk = PhaseoSdk::Phaseo.new(api_key: "test", enable_deprecation_warnings: false)
    sdk.instance_variable_set(:@raw_client, transport)
    transport.define_singleton_method(:build_request) do |**args|
      http, request = super(**args)
      http.define_singleton_method(:request) do |req|
        paths << req.path
        if req.method == "GET" && paths.size.odd?
          error = Net::HTTPServiceUnavailable.new("1.1", "503", "Unavailable")
          error["Retry-After"] = "0"
          error
        else
          response = Net::HTTPOK.new("1.1", "200", "OK")
          response["Content-Type"] = "application/json"
          response.define_singleton_method(:body) { bytes }
          response
        end
      end
      [http, request]
    end

    downloads = {
      "/v1/files/#{segment}/content" => -> { sdk.retrieve_file_content(id) },
      "/v1/videos/#{segment}/content" => -> { sdk.retrieve_video_content(id) },
      "/v1/batches/#{segment}/results" => -> { Phaseo::Gen::Operations.retrieveBatchResults(transport, path: { "batch_id" => id }) }
    }
    downloads.each do |path, download|
      paths.clear
      events.clear
      result = download.call
      assert_equal bytes, result
      assert_equal Encoding::BINARY, result.encoding
      assert_equal [path, path], paths
      assert_equal [[:request, 0], [:retry, 1], [:request, 1], [:response, 1]], events
    end

    assert_equal({ "value" => 1 }, sdk.get_video_download_url(id))
    assert_equal "/v1/videos/#{segment}/download_url", paths.last
    assert_raises(ArgumentError) { sdk.retrieve_file_content("..") }
    assert_raises(ArgumentError) { sdk.retrieve_video_content(".") }
  end
end
