require "minitest/autorun"
require_relative "../lib/index"

class AsyncJobsTest < Minitest::Test
  def test_async_jobs_resource_builds_expected_url
    client = PhaseoSdk::Phaseo.new(api_key: "test", enable_deprecation_warnings: false)

    assert_equal(
      "wss://api.phaseo.app/v1/async/video/video%20123/ws?interval_ms=1500&close_on_terminal=false",
      client.async_jobs.websocket_url("video", "video 123", interval_ms: 1500, close_on_terminal: false)
    )
  end

  def test_wait_stops_before_a_late_second_poll
    calls = 0
    job = PhaseoSdk::JobHandle.new(kind: "batch", id: "1",
      fetch: ->(_) { calls += 1; calls == 1 ? "queued" : "completed" },
      status: ->(value) { value })
    error = assert_raises(RuntimeError) { job.wait(interval: 0.03, timeout: 0.005) }
    assert_equal "Timed out waiting for Phaseo job", error.message
    assert_equal 1, calls
  end
end
