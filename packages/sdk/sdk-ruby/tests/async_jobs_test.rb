require "minitest/autorun"
require_relative "../lib/index"

class AsyncJobsTest < Minitest::Test
  def test_status_callback_can_exhaust_deadline
    elapsed = 0
    job = PhaseoSdk::JobHandle.new(kind: "batch", id: "1", fetch: ->(_) { "queued" },
      status: ->(value) { elapsed += 1; value })
    job.define_singleton_method(:monotonic_time) { elapsed }
    job.define_singleton_method(:sleep) { |_| raise "unexpected sleep" }
    error = assert_raises(RuntimeError) { job.wait(timeout: 1) }
    assert_equal "Timed out waiting for Phaseo job", error.message
  end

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
    elapsed = 0.0
    advance = lambda do |seconds|
      assert_equal 0.0, elapsed
      assert_equal 0.005, seconds
      elapsed += seconds
    end
    job.define_singleton_method(:monotonic_time) { elapsed }
    job.define_singleton_method(:sleep) { |seconds| advance.call(seconds) }
    error = assert_raises(RuntimeError) { job.wait(interval: 0.03, timeout: 0.005) }
    assert_equal 0.005, elapsed
    assert_equal "Timed out waiting for Phaseo job", error.message
    assert_equal 1, calls
  end
end
