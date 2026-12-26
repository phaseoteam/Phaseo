<?php
declare(strict_types=1);

namespace Phaseo\Sdk;

use RuntimeException;

// Shadow the SDK's clock and sleep only in this standalone test process.
$elapsedNs = 0;
function hrtime(bool $asNumber): int
{
    global $elapsedNs;
    return $elapsedNs;
}

function usleep(int $microseconds): void
{
    global $elapsedNs;
    assert_true($microseconds === 5000 && $elapsedNs === 0, 'expected one sleep capped at the deadline');
    $elapsedNs += $microseconds * 1000;
}

require_once __DIR__ . "/../src/index.php";

use Phaseo\Sdk\Phaseo;

function assert_true(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

$client = new Phaseo(apiKey: "test", enableDeprecationWarnings: false);

assert_true(
    $client->asyncJobs()->websocketUrl("video", "video 123", 1500, false) ===
        "wss://api.phaseo.app/v1/async/video/video%20123/ws?interval_ms=1500&close_on_terminal=false",
    "expected async jobs resource websocket URL"
);

$calls = 0;
$job = new \Phaseo\Sdk\JobHandle('batch', '1', function () use (&$calls) {
    return ['status' => ++$calls === 1 ? 'queued' : 'completed'];
}, fn ($value) => $value['status']);
try {
    $job->wait(0.03, 0.005);
    throw new RuntimeException('Expected timeout');
} catch (RuntimeException $error) {
    assert_true($error->getMessage() === 'Timed out waiting for Phaseo job', 'expected timeout');
}
assert_true($calls === 1, 'unexpected poll after deadline');
assert_true($elapsedNs === 5000000, 'expected the deadline to be reached');
$job = new JobHandle('batch', '2', fn () => ['status' => 'queued'], function ($value) use (&$elapsedNs) {
    $elapsedNs += 1000000000;
    return $value['status'];
});
try {
    $job->wait(0.03, 0.5);
    throw new RuntimeException('Expected timeout after status callback');
} catch (RuntimeException $error) {
    assert_true($error->getMessage() === 'Timed out waiting for Phaseo job', 'expected timeout before sleeping');
}
echo "php async jobs tests ok" . PHP_EOL;
