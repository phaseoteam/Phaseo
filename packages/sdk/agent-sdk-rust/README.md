# Phaseo Agent SDK for Rust

Build tool-using agents on [Phaseo Gateway](https://phaseo.app) with native Rust types.

## Install

```toml
[dependencies]
phaseo = "0.2"
phaseo-agent = "0.2"
serde_json = "1"
```

## Quick start

```rust
use phaseo_agent::{
    create_agent, create_gateway_agent_client, define_tool, AgentDefinition,
    RunOptions, Tool,
};
use serde_json::json;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let lookup = define_tool(Tool::new(
        "lookup",
        "Look up a Phaseo documentation topic",
        json!({
            "type": "object",
            "properties": {"topic": {"type": "string"}},
            "required": ["topic"]
        }),
        |input, _context| Ok(json!({"topic": input["topic"], "found": true})),
    ));

    let agent = create_agent(
        AgentDefinition::new("docs-agent", "openai/gpt-5.4-nano")
            .instructions("Use the lookup tool when it helps.")
            .tool(lookup),
    );
    let mut client = create_gateway_agent_client("openai/gpt-5.4-nano")?;
    let result = agent.run(&mut client, RunOptions::new("Explain routing presets"))?;

    println!("{}", result.output);
    Ok(())
}
```

Set `PHASEO_API_KEY` before running. Unreleased: `GatewayAgentClient::from_api_key_provider`, the credential-provider helpers, and the streaming, progress, concurrent-tool, timeout, schema-validation, rejection, stop-condition and cancellation APIs are on main and will ship in the next crate release; published 0.2.0 does not include them yet.

In a GitHub Actions job or Vercel deployment in the trusted workloads beta, you can use its short-lived OIDC token instead of an API key: set up a trust policy in Settings → API Keys → Trusted workloads, then build the client with a credential provider. It is called before every model request and retry.

```rust
use phaseo_agent::GatewayAgentClient;

let mut client = GatewayAgentClient::from_api_key_provider(
    phaseo::auth::github_actions_token(), // or phaseo::auth::vercel_token()
    "openai/gpt-5.4-nano",
);
```

`GatewayAgentClient::new` also accepts any `phaseo::Phaseo`, including one built with `Phaseo::from_api_key_provider`. See the Phaseo Rust SDK README for the helpers' options.

Agent runs support model retries, local and externally fulfilled tools, approval gates, rejections by call ID, human-review pauses, resumption, lifecycle events, usage aggregation, and serializable run state.

Local tools run concurrently on threads. Use `Tool::timeout` to fail a run when a tool takes too long, `Tool::output_schema` to validate a tool result, and `RuntimeContext::emit_progress` to stream `tool.preliminary_result` events. Inputs are validated against each tool's `parameters` JSON Schema before the tool runs.

```rust
use std::time::Duration;

let tool = Tool::new("slow", "Do work", json!({"type": "object"}), |input, context| {
    context.emit_progress(json!({"stage": "started"}));
    Ok(input)
})
.timeout(Duration::from_secs(10))
.output_schema(json!({"type": "object"}));
```

Set `RunOptions::stream(true)` to use the Responses SSE stream and emit `model.delta` events through the event callback. Pass `RunOptions::signal(token)` or `ContinueOptions::signal(token)` to stop cooperatively; a cancelled run returns with status `cancelled`. Use `ContinueOptions::reject(call_id, reason)` to reject an approval-gated call instead of approving it. `AgentDefinition::stop_when` stops a run with a custom reason, and `GatewayAgentClient::with_request_options` adds extra Responses API fields to each model turn.

```rust
let token = phaseo_agent::CancellationToken::new();
let result = agent.run_with_events(
    &mut client,
    RunOptions::new("Summarize the release").stream(true).signal(token.clone()),
    Some(&mut |event| println!("{}", event.event_type)),
)?;
```

## Development

```bash
rustfmt --check packages/sdk/agent-sdk-rust/src/lib.rs
cargo clippy --manifest-path packages/sdk/agent-sdk-rust/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path packages/sdk/agent-sdk-rust/Cargo.toml --all-targets
cargo package --manifest-path packages/sdk/agent-sdk-rust/Cargo.toml
```
