<?php
declare(strict_types=1);

require_once __DIR__ . "/../src/index.php";

use Phaseo\Sdk\Phaseo;

function assert_true(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

final class FakeModelsClient extends \Phaseo\Gen\Client
{
    public array $calls = [];

    public function __construct()
    {
        parent::__construct("https://example.test");
    }

    public function request(string $method, string $path, ?array $query = null, ?array $headers = null, $body = null)
    {
        $this->calls[] = [$method, $path, $query, $headers, $body];
        return [
            "ok" => true,
            "availability_mode" => "all",
            "models" => [
                [
                    "id" => "openai/gpt-5-mini",
                    "providers" => [
                        [
                            "api_provider_id" => "openai",
                            "availability_status" => "coming_soon",
                            "availability_reason" => "scheduled",
                        ],
                    ],
                ],
            ],
        ];
    }
}

$client = new Phaseo(
    apiKey: "test",
    basePath: "https://api.phaseo.app/v1",
    enableDeprecationWarnings: false
);

$fake = new FakeModelsClient();
$ref = new ReflectionClass($client);
$prop = $ref->getProperty("client");
$prop->setAccessible(true);
$prop->setValue($client, $fake);

$response = $client->listModels(["availability" => "all"]);
assert_true(($response["availability_mode"] ?? null) === "all", "expected availability_mode");
assert_true(($response["models"][0]["providers"][0]["availability_status"] ?? null) === "coming_soon", "expected availability_status");
assert_true(($response["models"][0]["providers"][0]["availability_reason"] ?? null) === "scheduled", "expected availability_reason");
assert_true($fake->calls === [
    ["GET", "/models", ["availability" => "all"], null, null],
], "expected request call for models discovery");

$report = Phaseo::checkParameterSupport([
    "id" => "openai/example",
    "endpoints" => [[
        "id" => "openai:responses", "endpoint" => "responses", "routable" => true, "status" => "active",
        "provider" => ["id" => "openai"],
        "capabilities" => ["parameters" => ["temperature"], "parameter_details" => ["temperature" => ["supported" => true, "minimum" => 0, "maximum" => 1]]],
    ]],
], ["temperature" => 1.5]);
assert_true($report["ok"] === false, "expected invalid value to be highlighted");
assert_true($report["parameters"][0]["status"] === "supported", "expected parameter name support");
assert_true($report["parameters"][0]["accepted_by"] === [], "expected no accepting route");

$routes = [];
foreach ([["7", ["a"]], [7, ["b"]], ["x", ["a", "b"]], ["x", []], ["y", ["a", "b"]]] as [$id, $names]) {
    $routes[] = ["id" => $id, "routable" => true, "status" => "active", "capabilities" => ["parameters" => $names]];
}
$report = Phaseo::checkParameterSupport(["endpoints" => $routes], ["a" => 1, "b" => 2]);
assert_true(array_column($report["matching_routes"], "id") === ["x", "x", "y"], "expected strict IDs, duplicates and route order");

echo "php models tests ok" . PHP_EOL;
