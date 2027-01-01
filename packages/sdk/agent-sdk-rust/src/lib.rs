#![forbid(unsafe_code)]

use std::error::Error;
use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use phaseo::{ApiKeyProvider, Phaseo};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

static RUN_SEQUENCE: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentError {
    message: String,
}

impl AgentError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for AgentError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl Error for AgentError {}

impl From<phaseo::PhaseoError> for AgentError {
    fn from(error: phaseo::PhaseoError) -> Self {
        Self::new(error.to_string())
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub input: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Message {
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub is_error: bool,
}

impl Message {
    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".to_string(),
            content: content.into(),
            ..Self::default()
        }
    }

    pub fn assistant(content: impl Into<String>) -> Self {
        Self {
            role: "assistant".to_string(),
            content: content.into(),
            ..Self::default()
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct UsageSummary {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub total_tokens: u64,
    pub cost: f64,
}

impl UsageSummary {
    fn add(&mut self, other: &Self) {
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.cached_tokens += other.cached_tokens;
        self.total_tokens += other.total_tokens;
        self.cost += other.cost;
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ModelRequest {
    pub agent_id: String,
    pub model: String,
    pub instructions: String,
    pub messages: Vec<Message>,
    pub tools: Vec<ToolSpec>,
    #[serde(default)]
    pub context: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ModelResponse {
    pub message: Message,
    #[serde(default)]
    pub usage: UsageSummary,
    pub request_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub finish_reason: Option<String>,
}

pub trait ModelClient {
    fn generate(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError>;

    /// Streams a model turn, calling `on_event` for each provider event before
    /// returning the completed response. The default falls back to `generate`.
    fn generate_stream(
        &mut self,
        request: &ModelRequest,
        on_event: &mut dyn FnMut(&Value),
    ) -> Result<ModelResponse, AgentError> {
        let _ = on_event;
        self.generate(request)
    }
}

/// A cooperative cancellation signal for an agent run.
#[derive(Clone, Debug, Default)]
pub struct CancellationToken {
    cancelled: Arc<AtomicBool>,
}

impl CancellationToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ToolSpec {
    pub id: String,
    pub description: String,
    pub parameters: Value,
}

pub type ToolExecutor =
    Arc<dyn Fn(Value, &RuntimeContext) -> Result<Value, AgentError> + Send + Sync>;

#[derive(Clone)]
pub struct Tool {
    pub id: String,
    pub description: String,
    pub parameters: Value,
    pub execute: Option<ToolExecutor>,
    pub require_approval: bool,
    pub timeout: Option<Duration>,
    pub output_schema: Option<Value>,
}

impl fmt::Debug for Tool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Tool")
            .field("id", &self.id)
            .field("description", &self.description)
            .field("parameters", &self.parameters)
            .field("has_executor", &self.execute.is_some())
            .field("require_approval", &self.require_approval)
            .field("timeout", &self.timeout)
            .field("has_output_schema", &self.output_schema.is_some())
            .finish()
    }
}

impl Tool {
    pub fn new<F>(
        id: impl Into<String>,
        description: impl Into<String>,
        parameters: Value,
        execute: F,
    ) -> Self
    where
        F: Fn(Value, &RuntimeContext) -> Result<Value, AgentError> + Send + Sync + 'static,
    {
        Self {
            id: id.into(),
            description: description.into(),
            parameters,
            execute: Some(Arc::new(execute)),
            require_approval: false,
            timeout: None,
            output_schema: None,
        }
    }

    pub fn external(
        id: impl Into<String>,
        description: impl Into<String>,
        parameters: Value,
    ) -> Self {
        Self {
            id: id.into(),
            description: description.into(),
            parameters,
            execute: None,
            require_approval: false,
            timeout: None,
            output_schema: None,
        }
    }

    pub fn require_approval(mut self) -> Self {
        self.require_approval = true;
        self
    }

    /// Fails the run if the tool does not finish within `timeout`.
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    /// Validates the tool's output against this JSON Schema before returning it to the model.
    pub fn output_schema(mut self, schema: Value) -> Self {
        self.output_schema = Some(schema);
        self
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            id: self.id.clone(),
            description: self.description.clone(),
            parameters: self.parameters.clone(),
        }
    }
}

pub fn define_tool(tool: Tool) -> Tool {
    tool
}

pub type ProgressEmitter = Arc<dyn Fn(Value) + Send + Sync>;

#[derive(Clone)]
pub struct RuntimeContext {
    pub run_id: String,
    pub agent_id: String,
    pub step_index: usize,
    pub context: Value,
    pub tool_call: ToolCall,
    pub progress: Option<ProgressEmitter>,
}

impl fmt::Debug for RuntimeContext {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RuntimeContext")
            .field("run_id", &self.run_id)
            .field("agent_id", &self.agent_id)
            .field("step_index", &self.step_index)
            .field("context", &self.context)
            .field("tool_call", &self.tool_call)
            .field("has_progress", &self.progress.is_some())
            .finish()
    }
}

impl RuntimeContext {
    /// Emits a preliminary result while the tool is running.
    pub fn emit_progress(&self, progress: impl Into<Value>) {
        if let Some(emitter) = &self.progress {
            emitter(progress.into());
        }
    }
}

#[derive(Clone, Debug)]
pub struct HumanReviewContext {
    pub run_id: String,
    pub agent_id: String,
    pub step_index: usize,
    pub messages: Vec<Message>,
    pub response: ModelResponse,
    pub context: Value,
}

#[derive(Clone, Debug)]
pub struct HumanReviewRequest {
    pub reason: String,
    pub payload: Value,
}

pub type HumanReviewer =
    Arc<dyn Fn(&HumanReviewContext) -> Option<HumanReviewRequest> + Send + Sync>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct StopContext {
    pub steps: Vec<RunStep>,
    pub usage: UsageSummary,
    pub elapsed_ms: u64,
}

pub type StopCondition = Arc<dyn Fn(&StopContext) -> Option<String> + Send + Sync>;

#[derive(Clone)]
pub struct AgentDefinition {
    pub id: String,
    pub model: String,
    pub instructions: String,
    pub tools: Vec<Tool>,
    pub max_steps: usize,
    pub max_retries: usize,
    pub retry_backoff: Duration,
    pub human_review: Option<HumanReviewer>,
    pub stop_when: Option<StopCondition>,
}

impl fmt::Debug for AgentDefinition {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AgentDefinition")
            .field("id", &self.id)
            .field("model", &self.model)
            .field("instructions", &self.instructions)
            .field("tools", &self.tools)
            .field("max_steps", &self.max_steps)
            .field("max_retries", &self.max_retries)
            .field("retry_backoff", &self.retry_backoff)
            .field("has_human_review", &self.human_review.is_some())
            .field("has_stop_when", &self.stop_when.is_some())
            .finish()
    }
}

impl AgentDefinition {
    pub fn new(id: impl Into<String>, model: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            model: model.into(),
            instructions: String::new(),
            tools: Vec::new(),
            max_steps: 8,
            max_retries: 0,
            retry_backoff: Duration::from_millis(250),
            human_review: None,
            stop_when: None,
        }
    }

    pub fn instructions(mut self, instructions: impl Into<String>) -> Self {
        self.instructions = instructions.into();
        self
    }

    pub fn tool(mut self, tool: Tool) -> Self {
        self.tools.push(tool);
        self
    }

    pub fn max_steps(mut self, max_steps: usize) -> Self {
        self.max_steps = max_steps.max(1);
        self
    }

    pub fn model_retries(mut self, max_retries: usize, backoff: Duration) -> Self {
        self.max_retries = max_retries;
        self.retry_backoff = backoff;
        self
    }

    pub fn human_review<F>(mut self, reviewer: F) -> Self
    where
        F: Fn(&HumanReviewContext) -> Option<HumanReviewRequest> + Send + Sync + 'static,
    {
        self.human_review = Some(Arc::new(reviewer));
        self
    }

    /// Returns a stop reason to stop the run after a step, or `None` to continue.
    pub fn stop_when<F>(mut self, condition: F) -> Self
    where
        F: Fn(&StopContext) -> Option<String> + Send + Sync + 'static,
    {
        self.stop_when = Some(Arc::new(condition));
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct PendingToolCall {
    pub call: ToolCall,
    pub kind: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct HumanPause {
    pub reason: String,
    pub payload: Value,
    pub kind: String,
    pub pending_tool_calls: Vec<PendingToolCall>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RunStep {
    pub index: usize,
    pub status: String,
    pub model_attempts: usize,
    pub tool_calls: Vec<ToolCall>,
    pub request_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub finish_reason: Option<String>,
    pub error: Option<String>,
    pub usage: UsageSummary,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RunRecord {
    pub id: String,
    pub agent_id: String,
    pub model: String,
    pub max_steps: usize,
    pub status: String,
    pub input: Value,
    pub context: Value,
    pub step_count: usize,
    pub pause: Option<HumanPause>,
    pub stop_reason: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RunResult {
    pub run: RunRecord,
    pub steps: Vec<RunStep>,
    pub output: Value,
    pub messages: Vec<Message>,
    pub usage: UsageSummary,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct AgentEvent {
    pub event_type: String,
    pub run_id: String,
    pub agent_id: String,
    pub timestamp_ms: u64,
    pub details: Value,
}

#[derive(Clone, Debug)]
pub struct RunOptions {
    pub input: Value,
    pub context: Value,
    pub model: Option<String>,
    pub max_steps: Option<usize>,
    pub stream: bool,
    pub signal: Option<CancellationToken>,
}

impl RunOptions {
    pub fn new(input: impl Into<Value>) -> Self {
        Self {
            input: input.into(),
            context: Value::Null,
            model: None,
            max_steps: None,
            stream: false,
            signal: None,
        }
    }

    pub fn stream(mut self, stream: bool) -> Self {
        self.stream = stream;
        self
    }

    pub fn signal(mut self, signal: CancellationToken) -> Self {
        self.signal = Some(signal);
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ToolDecision {
    pub tool_call_id: String,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ToolOutput {
    pub tool_call_id: String,
    pub output: Value,
}

#[derive(Clone, Debug)]
pub struct ContinueOptions {
    pub result: RunResult,
    pub human_input: Option<String>,
    pub approvals: Vec<ToolDecision>,
    pub rejections: Vec<ToolDecision>,
    pub tool_outputs: Vec<ToolOutput>,
    pub signal: Option<CancellationToken>,
}

impl ContinueOptions {
    pub fn new(result: RunResult) -> Self {
        Self {
            result,
            human_input: None,
            approvals: Vec::new(),
            rejections: Vec::new(),
            tool_outputs: Vec::new(),
            signal: None,
        }
    }

    pub fn reject(mut self, tool_call_id: impl Into<String>, reason: Option<String>) -> Self {
        self.rejections.push(ToolDecision {
            tool_call_id: tool_call_id.into(),
            reason,
        });
        self
    }

    pub fn signal(mut self, signal: CancellationToken) -> Self {
        self.signal = Some(signal);
        self
    }
}

pub struct Agent {
    definition: AgentDefinition,
}

pub fn create_agent(definition: AgentDefinition) -> Agent {
    Agent { definition }
}

impl Agent {
    pub fn run(
        &self,
        client: &mut dyn ModelClient,
        options: RunOptions,
    ) -> Result<RunResult, AgentError> {
        self.run_with_events(client, options, None)
    }

    pub fn run_with_events(
        &self,
        client: &mut dyn ModelClient,
        options: RunOptions,
        mut on_event: Option<&mut dyn FnMut(&AgentEvent)>,
    ) -> Result<RunResult, AgentError> {
        let timestamp = now_ms();
        let run_id = new_run_id();
        let stream = options.stream;
        let signal = options.signal;
        let model = options
            .model
            .unwrap_or_else(|| self.definition.model.clone());
        let max_steps = options
            .max_steps
            .unwrap_or(self.definition.max_steps)
            .max(1);
        let input = options.input;
        let mut result = RunResult {
            run: RunRecord {
                id: run_id.clone(),
                agent_id: self.definition.id.clone(),
                model,
                max_steps,
                status: "running".to_string(),
                input: input.clone(),
                context: options.context,
                step_count: 0,
                pause: None,
                stop_reason: None,
                created_at_ms: timestamp,
                updated_at_ms: timestamp,
            },
            steps: Vec::new(),
            output: Value::Null,
            messages: vec![Message::user(value_to_text(&input))],
            usage: UsageSummary::default(),
        };
        emit(&mut on_event, &result, "run.started", Value::Null);
        self.drive(client, &mut result, &mut on_event, stream, signal.as_ref())?;
        Ok(result)
    }

    pub fn continue_run(
        &self,
        client: &mut dyn ModelClient,
        options: ContinueOptions,
    ) -> Result<RunResult, AgentError> {
        self.continue_with_events(client, options, None)
    }

    pub fn continue_with_events(
        &self,
        client: &mut dyn ModelClient,
        options: ContinueOptions,
        mut on_event: Option<&mut dyn FnMut(&AgentEvent)>,
    ) -> Result<RunResult, AgentError> {
        let ContinueOptions {
            mut result,
            human_input,
            approvals,
            rejections,
            tool_outputs,
            signal,
        } = options;
        let pause = result
            .run
            .pause
            .clone()
            .ok_or_else(|| AgentError::new("Agent run is not waiting for human input"))?;

        if signal
            .as_ref()
            .map(CancellationToken::is_cancelled)
            .unwrap_or(false)
        {
            result.run.pause = None;
            self.finish_cancelled(&mut result, &mut on_event)?;
            return Ok(result);
        }
        if pause.kind == "human_review" {
            let input = human_input
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| AgentError::new("Human input is required to resume this run"))?;
            result.messages.push(Message::user(input));
        } else if self.resolve_pending_tools(
            &mut result,
            &pause,
            &approvals,
            &rejections,
            &tool_outputs,
            signal.as_ref(),
        )? {
            result.run.pause = None;
            self.finish_cancelled(&mut result, &mut on_event)?;
            return Ok(result);
        }

        result.run.pause = None;
        result.run.status = "running".to_string();
        result.run.updated_at_ms = now_ms();
        emit(&mut on_event, &result, "run.resumed", Value::Null);
        self.drive(client, &mut result, &mut on_event, false, signal.as_ref())?;
        Ok(result)
    }

    fn finish_cancelled(
        &self,
        result: &mut RunResult,
        on_event: &mut Option<&mut dyn FnMut(&AgentEvent)>,
    ) -> Result<(), AgentError> {
        result.run.status = "cancelled".to_string();
        result.run.stop_reason = Some("cancelled".to_string());
        result.run.updated_at_ms = now_ms();
        emit(on_event, result, "run.cancelled", Value::Null);
        Ok(())
    }

    fn drive(
        &self,
        client: &mut dyn ModelClient,
        result: &mut RunResult,
        on_event: &mut Option<&mut dyn FnMut(&AgentEvent)>,
        stream: bool,
        signal: Option<&CancellationToken>,
    ) -> Result<(), AgentError> {
        let max_steps = result.run.max_steps.max(1);

        while result.run.step_count < max_steps {
            if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                return self.finish_cancelled(result, on_event);
            }
            let step_index = result.run.step_count;
            emit(
                on_event,
                result,
                "model.request.started",
                json!({"step_index": step_index}),
            );

            let request = ModelRequest {
                agent_id: self.definition.id.clone(),
                model: result.run.model.clone(),
                instructions: self.definition.instructions.clone(),
                messages: result.messages.clone(),
                tools: self.definition.tools.iter().map(Tool::spec).collect(),
                context: result.run.context.clone(),
            };

            let (response, attempts) = if stream {
                let mut on_stream = |attempt: usize, event: Option<&Value>| {
                    if let Some(event) = event {
                        emit(
                            on_event,
                            result,
                            "model.delta",
                            json!({
                                "step_index": step_index,
                                "attempt": attempt,
                                "delta": event.get("delta").cloned().unwrap_or(Value::Null),
                                "event": event,
                            }),
                        );
                    } else {
                        emit(
                            on_event,
                            result,
                            "model.attempt.started",
                            json!({"step_index": step_index, "attempt": attempt}),
                        );
                    }
                };
                match self.generate_with_retry_stream(client, &request, signal, &mut on_stream)? {
                    Some(result) => result,
                    None => return self.finish_cancelled(result, on_event),
                }
            } else {
                match self.generate_with_retry(client, &request, signal)? {
                    Some(result) => result,
                    None => return self.finish_cancelled(result, on_event),
                }
            };
            result.run.step_count += 1;
            result.run.updated_at_ms = now_ms();
            result.usage.add(&response.usage);
            result.messages.push(response.message.clone());
            result.steps.push(RunStep {
                index: step_index,
                status: "completed".to_string(),
                model_attempts: attempts,
                tool_calls: response.message.tool_calls.clone(),
                request_id: response.request_id.clone(),
                provider: response.provider.clone(),
                model: response.model.clone(),
                finish_reason: response.finish_reason.clone(),
                error: None,
                usage: response.usage.clone(),
            });
            emit(
                on_event,
                result,
                "model.response.completed",
                json!({"step_index": step_index, "attempts": attempts}),
            );
            if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                return self.finish_cancelled(result, on_event);
            }

            if !response.message.tool_calls.is_empty() {
                let pending = self.pending_tools(&response.message.tool_calls)?;
                let automatic: Vec<ToolCall> = response
                    .message
                    .tool_calls
                    .iter()
                    .filter(|call| !pending.iter().any(|item| item.call.id == call.id))
                    .cloned()
                    .collect();
                self.execute_tools(result, &automatic, on_event)?;
                if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                    return self.finish_cancelled(result, on_event);
                }
                if !pending.is_empty() {
                    let pause_kind = if pending.iter().all(|call| call.kind == "external_output") {
                        "external_output"
                    } else if pending.iter().all(|call| call.kind == "approval") {
                        "tool_approval"
                    } else {
                        "tool_input"
                    };
                    result.run.status = "waiting_for_human".to_string();
                    result.run.pause = Some(HumanPause {
                        reason: "Pending tool calls require input".to_string(),
                        payload: json!({"tool_calls": pending}),
                        kind: pause_kind.to_string(),
                        pending_tool_calls: pending,
                    });
                    emit(on_event, result, "run.paused", Value::Null);
                    return Ok(());
                }
                if let Some(reason) = self.stop_reason(result) {
                    result.run.status = "stopped".to_string();
                    result.run.stop_reason = Some(reason);
                    result.output = Value::String(response.message.content.clone());
                    result.run.updated_at_ms = now_ms();
                    emit(on_event, result, "run.stopped", Value::Null);
                    return Ok(());
                }
                continue;
            }

            if let Some(reviewer) = &self.definition.human_review {
                let review_context = HumanReviewContext {
                    run_id: result.run.id.clone(),
                    agent_id: result.run.agent_id.clone(),
                    step_index,
                    messages: result.messages.clone(),
                    response: response.clone(),
                    context: result.run.context.clone(),
                };
                if let Some(review) = reviewer(&review_context) {
                    result.run.status = "waiting_for_human".to_string();
                    result.run.pause = Some(HumanPause {
                        reason: review.reason,
                        payload: review.payload,
                        kind: "human_review".to_string(),
                        pending_tool_calls: Vec::new(),
                    });
                    emit(on_event, result, "run.paused", Value::Null);
                    return Ok(());
                }
            }

            if let Some(reason) = self.stop_reason(result) {
                result.run.status = "stopped".to_string();
                result.run.stop_reason = Some(reason);
                result.output = Value::String(response.message.content);
                result.run.updated_at_ms = now_ms();
                emit(on_event, result, "run.stopped", Value::Null);
                return Ok(());
            }

            result.output = Value::String(response.message.content);
            result.run.status = "completed".to_string();
            emit(on_event, result, "run.completed", Value::Null);
            return Ok(());
        }

        if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
            return self.finish_cancelled(result, on_event);
        }
        result.run.status = "stopped".to_string();
        result.run.stop_reason = Some(format!("max_steps:{max_steps}"));
        emit(
            on_event,
            result,
            "run.stopped",
            json!({"reason": result.run.stop_reason}),
        );
        Ok(())
    }

    fn generate_with_retry(
        &self,
        client: &mut dyn ModelClient,
        request: &ModelRequest,
        signal: Option<&CancellationToken>,
    ) -> Result<Option<(ModelResponse, usize)>, AgentError> {
        let mut attempts = 0;
        loop {
            if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                return Ok(None);
            }
            attempts += 1;
            match client.generate(request) {
                Ok(response) => return Ok(Some((response, attempts))),
                Err(_) if attempts <= self.definition.max_retries => {
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                    if !self.definition.retry_backoff.is_zero() {
                        thread::sleep(self.definition.retry_backoff);
                    }
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                }
                Err(error) => {
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                    return Err(error);
                }
            }
        }
    }

    fn stop_reason(&self, result: &RunResult) -> Option<String> {
        let condition = self.definition.stop_when.as_ref()?;
        condition(&StopContext {
            steps: result.steps.clone(),
            usage: result.usage.clone(),
            elapsed_ms: now_ms().saturating_sub(result.run.created_at_ms),
        })
    }

    fn generate_with_retry_stream(
        &self,
        client: &mut dyn ModelClient,
        request: &ModelRequest,
        signal: Option<&CancellationToken>,
        on_stream: &mut dyn FnMut(usize, Option<&Value>),
    ) -> Result<Option<(ModelResponse, usize)>, AgentError> {
        let mut attempts = 0;
        loop {
            if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                return Ok(None);
            }
            attempts += 1;
            on_stream(attempts, None);
            let result = {
                let mut on_event = |event: &Value| on_stream(attempts, Some(event));
                client.generate_stream(request, &mut on_event)
            };
            match result {
                Ok(response) => return Ok(Some((response, attempts))),
                Err(_) if attempts <= self.definition.max_retries => {
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                    if !self.definition.retry_backoff.is_zero() {
                        thread::sleep(self.definition.retry_backoff);
                    }
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                }
                Err(error) => {
                    if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                        return Ok(None);
                    }
                    return Err(error);
                }
            }
        }
    }

    fn pending_tools(&self, calls: &[ToolCall]) -> Result<Vec<PendingToolCall>, AgentError> {
        calls
            .iter()
            .filter_map(|call| {
                let tool = self
                    .definition
                    .tools
                    .iter()
                    .find(|tool| tool.id == call.name);
                match tool {
                    None => Some(Err(AgentError::new(format!(
                        "Model requested unknown tool: {}",
                        call.name
                    )))),
                    Some(tool) if tool.require_approval => Some(Ok(PendingToolCall {
                        call: call.clone(),
                        kind: "approval".to_string(),
                        reason: "Tool requires approval".to_string(),
                    })),
                    Some(tool) if tool.execute.is_none() => Some(Ok(PendingToolCall {
                        call: call.clone(),
                        kind: "external_output".to_string(),
                        reason: "Tool output must be supplied externally".to_string(),
                    })),
                    Some(_) => None,
                }
            })
            .collect()
    }

    fn execute_tools(
        &self,
        result: &mut RunResult,
        calls: &[ToolCall],
        on_event: &mut Option<&mut dyn FnMut(&AgentEvent)>,
    ) -> Result<(), AgentError> {
        if calls.is_empty() {
            return Ok(());
        }
        enum ToolMessage {
            Progress {
                index: usize,
                value: Value,
            },
            Done {
                index: usize,
                output: Value,
                is_error: bool,
                completed_at: Instant,
            },
        }

        let step_index = result.run.step_count.saturating_sub(1);
        let (sender, receiver) = mpsc::channel::<ToolMessage>();
        let mut deadlines: Vec<Option<Instant>> = Vec::with_capacity(calls.len());
        let mut results: Vec<Option<(Value, bool)>> = vec![None; calls.len()];
        let mut pending = calls.len();

        for (index, call) in calls.iter().enumerate() {
            let tool = self
                .definition
                .tools
                .iter()
                .find(|tool| tool.id == call.name)
                .ok_or_else(|| AgentError::new(format!("Unknown tool: {}", call.name)))?;
            validate_schema(&tool.parameters, &call.input).map_err(|error| {
                AgentError::new(format!("Invalid input for tool {}: {error}", call.name))
            })?;
            let executor = tool.execute.as_ref().ok_or_else(|| {
                AgentError::new(format!("Tool requires external output: {}", call.name))
            })?;
            let timeout = tool.timeout;
            deadlines.push(timeout.map(|timeout| Instant::now() + timeout));
            emit(
                on_event,
                result,
                "tool.started",
                json!({"step_index": step_index, "tool_call_id": call.id, "name": call.name}),
            );
            let progress_sender = sender.clone();
            let progress = Some(Arc::new(move |value: Value| {
                let _ = progress_sender.send(ToolMessage::Progress { index, value });
            }) as ProgressEmitter);
            let runtime = RuntimeContext {
                run_id: result.run.id.clone(),
                agent_id: result.run.agent_id.clone(),
                step_index,
                context: result.run.context.clone(),
                tool_call: call.clone(),
                progress,
            };
            let executor = Arc::clone(executor);
            let input = call.input.clone();
            let sender = sender.clone();
            thread::spawn(move || {
                let (output, is_error) = match executor(input, &runtime) {
                    Ok(output) => (output, false),
                    Err(error) => (json!({"error": error.to_string()}), true),
                };
                let _ = sender.send(ToolMessage::Done {
                    index,
                    output,
                    is_error,
                    completed_at: Instant::now(),
                });
            });
        }
        drop(sender);

        let timeout_error = |index: usize| -> AgentError {
            let tool = self
                .definition
                .tools
                .iter()
                .find(|tool| tool.id == calls[index].name);
            let name = tool.map(|tool| tool.id.as_str()).unwrap_or("unknown");
            let timeout_ms = tool
                .and_then(|tool| tool.timeout)
                .map(|timeout| timeout.as_millis())
                .unwrap_or(0);
            AgentError::new(format!("Tool {name} timed out after {timeout_ms} ms"))
        };
        macro_rules! process_message {
            ($message:expr) => {
                match $message {
                    ToolMessage::Progress { index, value } => {
                        let call = &calls[index];
                        emit(
                            on_event,
                            result,
                            "tool.preliminary_result",
                            json!({
                                "step_index": step_index,
                                "tool_call_id": call.id,
                                "name": call.name,
                                "result": value,
                            }),
                        );
                    }
                    ToolMessage::Done {
                        index,
                        output,
                        is_error,
                        completed_at,
                    } => {
                        if results[index].is_none() {
                            if let Some(deadline) = deadlines[index] {
                                if completed_at > deadline {
                                    return Err(timeout_error(index));
                                }
                            }
                            results[index] = Some((output, is_error));
                            pending -= 1;
                        }
                    }
                }
            };
        }
        let fill_disconnected = |results: &mut Vec<Option<(Value, bool)>>| {
            for slot in results.iter_mut() {
                if slot.is_none() {
                    *slot = Some((
                        json!({"error": "Tool execution stopped unexpectedly"}),
                        true,
                    ));
                }
            }
        };

        while pending > 0 {
            loop {
                match receiver.try_recv() {
                    Ok(message) => process_message!(message),
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        fill_disconnected(&mut results);
                        pending = 0;
                        break;
                    }
                }
            }
            if pending == 0 {
                break;
            }
            let now = Instant::now();
            if let Some(index) = deadlines
                .iter()
                .enumerate()
                .find(|(index, deadline)| {
                    results[*index].is_none() && deadline.map(|value| value <= now).unwrap_or(false)
                })
                .map(|(index, _)| index)
            {
                return Err(timeout_error(index));
            }
            let next_deadline = deadlines
                .iter()
                .enumerate()
                .filter(|(index, _)| results[*index].is_none())
                .filter_map(|(_, deadline)| *deadline)
                .min();
            let message = match next_deadline {
                Some(deadline) => receiver.recv_timeout(deadline.saturating_duration_since(now)),
                None => receiver
                    .recv()
                    .map_err(|_| mpsc::RecvTimeoutError::Disconnected),
            };
            match message {
                Ok(message) => process_message!(message),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    fill_disconnected(&mut results);
                    pending = 0;
                }
            }
        }

        for (index, call) in calls.iter().enumerate() {
            let (output, is_error) = results[index].clone().unwrap_or((Value::Null, true));
            let tool = self
                .definition
                .tools
                .iter()
                .find(|tool| tool.id == call.name)
                .ok_or_else(|| AgentError::new(format!("Unknown tool: {}", call.name)))?;
            if !is_error {
                if let Some(schema) = &tool.output_schema {
                    validate_schema(schema, &output).map_err(|error| {
                        AgentError::new(format!("Invalid output for tool {}: {error}", call.name))
                    })?;
                }
            }
            result.messages.push(Message {
                role: "tool".to_string(),
                content: value_to_text(&output),
                tool_call_id: Some(call.id.clone()),
                name: Some(call.name.clone()),
                is_error,
                ..Message::default()
            });
            emit(
                on_event,
                result,
                "tool.completed",
                json!({
                    "step_index": step_index,
                    "tool_call_id": call.id,
                    "name": call.name,
                    "is_error": is_error,
                }),
            );
        }
        Ok(())
    }

    fn resolve_pending_tools(
        &self,
        result: &mut RunResult,
        pause: &HumanPause,
        approvals: &[ToolDecision],
        rejections: &[ToolDecision],
        tool_outputs: &[ToolOutput],
        signal: Option<&CancellationToken>,
    ) -> Result<bool, AgentError> {
        for pending in &pause.pending_tool_calls {
            if signal.map(CancellationToken::is_cancelled).unwrap_or(false) {
                return Ok(true);
            }
            match pending.kind.as_str() {
                "external_output" => {
                    if let Some(output) = tool_outputs
                        .iter()
                        .find(|output| output.tool_call_id == pending.call.id)
                    {
                        result.messages.push(Message {
                            role: "tool".to_string(),
                            content: value_to_text(&output.output),
                            tool_call_id: Some(pending.call.id.clone()),
                            name: Some(pending.call.name.clone()),
                            ..Message::default()
                        });
                        continue;
                    }
                }
                "approval" => {
                    if let Some(rejection) = rejections
                        .iter()
                        .find(|decision| decision.tool_call_id == pending.call.id)
                    {
                        let reason = rejection
                            .reason
                            .clone()
                            .filter(|value| !value.trim().is_empty())
                            .unwrap_or_else(|| "Tool call rejected".to_string());
                        result.messages.push(Message {
                            role: "tool".to_string(),
                            content: value_to_text(&json!({"error": reason})),
                            tool_call_id: Some(pending.call.id.clone()),
                            name: Some(pending.call.name.clone()),
                            is_error: true,
                            ..Message::default()
                        });
                        continue;
                    }
                    let approved = approvals
                        .iter()
                        .any(|decision| decision.tool_call_id == pending.call.id);
                    if approved {
                        let tool = self
                            .definition
                            .tools
                            .iter()
                            .find(|tool| tool.id == pending.call.name)
                            .ok_or_else(|| {
                                AgentError::new(format!(
                                    "Model requested unknown tool: {}",
                                    pending.call.name
                                ))
                            })?;
                        if tool.execute.is_some() {
                            self.execute_tools(
                                result,
                                std::slice::from_ref(&pending.call),
                                &mut None,
                            )?;
                            continue;
                        }
                        if let Some(output) = tool_outputs
                            .iter()
                            .find(|output| output.tool_call_id == pending.call.id)
                        {
                            result.messages.push(Message {
                                role: "tool".to_string(),
                                content: value_to_text(&output.output),
                                tool_call_id: Some(pending.call.id.clone()),
                                name: Some(pending.call.name.clone()),
                                ..Message::default()
                            });
                            continue;
                        }
                    }
                }
                kind => {
                    return Err(AgentError::new(format!(
                        "Unknown pending tool call kind {kind} for {}",
                        pending.call.id
                    )));
                }
            }

            return Err(AgentError::new(format!(
                "No approval or external output supplied for tool call {}",
                pending.call.id
            )));
        }
        Ok(false)
    }
}

pub struct GatewayAgentClient {
    client: Phaseo,
    model: String,
    gateway_tools: Vec<Value>,
    extra_options: Option<Value>,
}

impl GatewayAgentClient {
    pub fn new(client: Phaseo, model: impl Into<String>) -> Self {
        Self {
            client,
            model: model.into(),
            gateway_tools: Vec::new(),
            extra_options: None,
        }
    }

    pub fn with_gateway_tools(mut self, tools: Vec<Value>) -> Self {
        self.gateway_tools = tools;
        self
    }

    /// Adds extra Responses API fields to every model turn. Normalized agent
    /// fields (`model`, `input`, `instructions`, `metadata`, and tools) take precedence.
    pub fn with_request_options(mut self, options: Value) -> Self {
        self.extra_options = Some(options);
        self
    }

    pub fn from_env(model: impl Into<String>) -> Result<Self, AgentError> {
        Ok(Self::new(agent_client(Phaseo::from_env()?), model))
    }

    /// Uses `provider` for the credential before every model request and retry, for example
    /// `phaseo::auth::github_actions_token()` in a trusted workload.
    pub fn from_api_key_provider(provider: ApiKeyProvider, model: impl Into<String>) -> Self {
        Self::new(agent_client(Phaseo::from_api_key_provider(provider)), model)
    }

    fn request_body(&self, request: &ModelRequest) -> Value {
        let model = if request.model.trim().is_empty() {
            &self.model
        } else {
            &request.model
        };
        let input = response_input(&request.messages);
        let mut tools: Vec<Value> = request
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "type": "function",
                    "name": tool.id,
                    "description": tool.description,
                    "parameters": tool.parameters,
                })
            })
            .collect();
        tools.extend(self.gateway_tools.iter().cloned());
        let mut body = json!({
            "model": model,
            "input": input,
            "metadata": {"phaseo_agent_id": request.agent_id},
        });
        if let Some(Value::Object(options)) = &self.extra_options {
            if let Some(object) = body.as_object_mut() {
                for (key, value) in options {
                    if !object.contains_key(key) {
                        object.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        if !request.instructions.is_empty() {
            body["instructions"] = Value::String(request.instructions.clone());
        }
        if !tools.is_empty() {
            body["tools"] = Value::Array(tools);
        }
        body
    }
}

fn agent_client(client: Phaseo) -> Phaseo {
    client
        .with_header("X-Phaseo-Client", "phaseo-agent-rust")
        .with_header("X-Phaseo-Client-Version", env!("CARGO_PKG_VERSION"))
}

pub fn create_gateway_agent_client(
    model: impl Into<String>,
) -> Result<GatewayAgentClient, AgentError> {
    GatewayAgentClient::from_env(model)
}

impl ModelClient for GatewayAgentClient {
    fn generate(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
        let body = self.request_body(request);
        let response = self.client.responses(&body)?;
        model_response_from_body(response.body, response.request_id)
    }

    fn generate_stream(
        &mut self,
        request: &ModelRequest,
        on_event: &mut dyn FnMut(&Value),
    ) -> Result<ModelResponse, AgentError> {
        let body = self.request_body(request);
        let mut stream = self.client.stream_responses(&body)?;
        let request_id = stream.request_id().map(str::to_string);
        let mut completed = None;
        for event in &mut stream {
            let event = event?;
            on_event(&event);
            if event.get("type").and_then(Value::as_str) == Some("response.completed") {
                if let Some(response) = event.get("response") {
                    completed = Some(response.clone());
                }
            }
        }
        let body = completed.ok_or_else(|| {
            AgentError::new("Streaming response ended without a response.completed event")
        })?;
        model_response_from_body(body, request_id)
    }
}

fn response_input(messages: &[Message]) -> Vec<Value> {
    let mut input = Vec::new();
    for message in messages {
        if message.role == "tool" {
            input.push(json!({
                "type": "function_call_output",
                "call_id": message.tool_call_id,
                "output": message.content,
            }));
            continue;
        }
        if !message.content.is_empty() {
            input.push(json!({
                "type": "message",
                "role": message.role,
                "content": message.content,
            }));
        }
        for call in &message.tool_calls {
            input.push(json!({
                "type": "function_call",
                "call_id": call.id,
                "name": call.name,
                "arguments": call.input.to_string(),
            }));
        }
    }
    input
}

fn model_response_from_body(
    mut body: Value,
    header_request_id: Option<String>,
) -> Result<ModelResponse, AgentError> {
    let mut text = match body.get_mut("output_text") {
        Some(Value::String(text)) => std::mem::take(text),
        _ => String::new(),
    };
    let mut tool_calls = Vec::new();
    if let Some(output) = body.get("output").and_then(Value::as_array) {
        for item in output {
            match item.get("type").and_then(Value::as_str) {
                Some("function_call") => {
                    let raw = item
                        .get("arguments")
                        .and_then(Value::as_str)
                        .unwrap_or("{}");
                    tool_calls.push(ToolCall {
                        id: item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        name: item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        input: serde_json::from_str(raw)
                            .unwrap_or_else(|_| Value::String(raw.into())),
                    });
                }
                Some("message") if text.is_empty() => {
                    text.extend(
                        item.get("content")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter_map(|part| part.get("text").and_then(Value::as_str)),
                    );
                }
                _ => {}
            }
        }
    }

    if text.is_empty() && tool_calls.is_empty() {
        return Err(AgentError::new(
            "Phaseo response contained neither output text nor tool calls",
        ));
    }

    let usage = body.get("usage").unwrap_or(&Value::Null);
    let input_tokens = integer(usage, &["input_tokens", "prompt_tokens"]);
    let output_tokens = integer(usage, &["output_tokens", "completion_tokens"]);
    let total_tokens = integer(usage, &["total_tokens"]).max(input_tokens + output_tokens);
    Ok(ModelResponse {
        message: Message {
            role: "assistant".to_string(),
            content: text,
            tool_calls,
            ..Message::default()
        },
        usage: UsageSummary {
            input_tokens,
            output_tokens,
            cached_tokens: usage
                .get("input_tokens_details")
                .and_then(|details| details.get("cached_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or_else(|| integer(usage, &["cached_tokens", "cache_read_input_tokens"])),
            total_tokens,
            cost: body
                .get("meta")
                .and_then(|meta| meta.get("cost"))
                .or_else(|| body.get("cost"))
                .and_then(Value::as_f64)
                .unwrap_or_default(),
        },
        request_id: header_request_id
            .or_else(|| body.get("id").and_then(Value::as_str).map(str::to_string)),
        provider: body
            .get("provider")
            .and_then(Value::as_str)
            .map(str::to_string),
        model: body
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
        finish_reason: body
            .get("status")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

fn integer(value: &Value, keys: &[&str]) -> u64 {
    keys.iter()
        .find_map(|key| value.get(key).and_then(Value::as_u64))
        .unwrap_or_default()
}

fn value_to_text(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| value.to_string())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

fn new_run_id() -> String {
    let sequence = RUN_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("run_{}_{sequence}", now_ms())
}

fn emit(
    handler: &mut Option<&mut dyn FnMut(&AgentEvent)>,
    result: &RunResult,
    event_type: &str,
    details: Value,
) {
    if let Some(handler) = handler.as_deref_mut() {
        handler(&AgentEvent {
            event_type: event_type.to_string(),
            run_id: result.run.id.clone(),
            agent_id: result.run.agent_id.clone(),
            timestamp_ms: now_ms(),
            details,
        });
    }
}

fn validate_schema(schema: &Value, value: &Value) -> Result<(), String> {
    validate_schema_at(schema, schema, value, 0)
}

fn validate_schema_at(
    schema: &Value,
    root: &Value,
    value: &Value,
    depth: usize,
) -> Result<(), String> {
    if depth > 64 {
        return Err("schema reference depth exceeded".to_string());
    }
    let schema = match schema {
        Value::Bool(true) | Value::Null => return Ok(()),
        Value::Bool(false) => return Err("value is not allowed".to_string()),
        Value::Object(object) => object,
        _ => return Ok(()),
    };
    if let Some(Value::String(reference)) = schema.get("$ref") {
        if !reference.starts_with('#') {
            return Err(format!("unsupported schema $ref: {reference}"));
        }
        let pointer = reference.trim_start_matches('#');
        let target = if pointer.is_empty() {
            root
        } else {
            root.pointer(pointer)
                .ok_or_else(|| format!("unresolved schema $ref: {reference}"))?
        };
        validate_schema_at(target, root, value, depth + 1)?;
    }
    if let Some(expected) = schema.get("type") {
        let types: Vec<&str> = match expected {
            Value::String(value) => vec![value.as_str()],
            Value::Array(values) => values.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        if !types.is_empty() && !types.iter().any(|kind| value_matches_type(value, kind)) {
            return Err(format!(
                "expected {}, got {}",
                types.join(" or "),
                json_type(value)
            ));
        }
    }
    if let Some(Value::Array(options)) = schema.get("enum") {
        if !options.iter().any(|option| option == value) {
            return Err(format!("value {value} is not one of the allowed values"));
        }
    }
    if let (Some(Value::Array(required)), Some(object)) =
        (schema.get("required"), value.as_object())
    {
        for key in required.iter().filter_map(Value::as_str) {
            if !object.contains_key(key) {
                return Err(format!("missing required property \"{key}\""));
            }
        }
    }
    if let Some(object) = value.as_object() {
        let properties = schema.get("properties").and_then(Value::as_object);
        if let Some(properties) = properties {
            for (key, subschema) in properties {
                if let Some(item) = object.get(key) {
                    validate_schema_at(subschema, root, item, depth + 1)
                        .map_err(|error| format!("{key}: {error}"))?;
                }
            }
        }
        match schema.get("additionalProperties") {
            Some(Value::Bool(false)) => {
                for key in object.keys() {
                    if properties
                        .map(|properties| !properties.contains_key(key))
                        .unwrap_or(true)
                    {
                        return Err(format!("unexpected property \"{key}\""));
                    }
                }
            }
            Some(additional @ Value::Object(_)) => {
                for (key, item) in object {
                    if properties
                        .map(|properties| !properties.contains_key(key))
                        .unwrap_or(true)
                    {
                        validate_schema_at(additional, root, item, depth + 1)
                            .map_err(|error| format!("{key}: {error}"))?;
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(array) = value.as_array() {
        if let Some(min) = schema.get("minItems").and_then(Value::as_u64) {
            if (array.len() as u64) < min {
                return Err(format!("expected at least {min} items"));
            }
        }
        if let Some(max) = schema.get("maxItems").and_then(Value::as_u64) {
            if (array.len() as u64) > max {
                return Err(format!("expected at most {max} items"));
            }
        }
        if let Some(items) = schema.get("items") {
            if let Value::Array(schemas) = items {
                for (index, item) in array.iter().enumerate() {
                    if let Some(subschema) = schemas.get(index) {
                        validate_schema_at(subschema, root, item, depth + 1)
                            .map_err(|error| format!("item {index}: {error}"))?;
                    }
                }
            } else {
                for (index, item) in array.iter().enumerate() {
                    validate_schema_at(items, root, item, depth + 1)
                        .map_err(|error| format!("item {index}: {error}"))?;
                }
            }
        }
    }
    if let Some(text) = value.as_str() {
        let length = text.chars().count() as u64;
        if let Some(min) = schema.get("minLength").and_then(Value::as_u64) {
            if length < min {
                return Err(format!("expected at least {min} characters"));
            }
        }
        if let Some(max) = schema.get("maxLength").and_then(Value::as_u64) {
            if length > max {
                return Err(format!("expected at most {max} characters"));
            }
        }
    }
    if let Some(number) = value.as_f64() {
        if let Some(min) = schema.get("minimum").and_then(Value::as_f64) {
            if number < min {
                return Err(format!("expected a value >= {min}"));
            }
        }
        if let Some(max) = schema.get("maximum").and_then(Value::as_f64) {
            if number > max {
                return Err(format!("expected a value <= {max}"));
            }
        }
    }
    if let Some(Value::Array(schemas)) = schema.get("allOf") {
        for subschema in schemas {
            validate_schema_at(subschema, root, value, depth + 1)?;
        }
    }
    if let Some(Value::Array(schemas)) = schema.get("anyOf") {
        if !schemas
            .iter()
            .any(|subschema| validate_schema_at(subschema, root, value, depth + 1).is_ok())
        {
            return Err("value does not match any allowed schema".to_string());
        }
    }
    if let Some(Value::Array(schemas)) = schema.get("oneOf") {
        let matches = schemas
            .iter()
            .filter(|subschema| validate_schema_at(subschema, root, value, depth + 1).is_ok())
            .count();
        if matches != 1 {
            return Err("value must match exactly one allowed schema".to_string());
        }
    }
    Ok(())
}

fn value_matches_type(value: &Value, kind: &str) -> bool {
    match kind {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "number" => value.is_number(),
        "integer" => {
            value.as_i64().is_some()
                || value.as_u64().is_some()
                || value
                    .as_f64()
                    .map(|number| number.is_finite() && number.fract() == 0.0)
                    .unwrap_or(false)
        }
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        _ => true,
    }
}

fn json_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configures_gateway_native_tools() {
        let client = GatewayAgentClient::new(
            Phaseo::new("test-key")
                .expect("test client")
                .with_base_url("https://api.phaseo.app/v1")
                .expect("test base URL"),
            "phaseo/free",
        )
        .with_gateway_tools(vec![json!({
            "type": "gateway:datetime",
            "parameters": { "timezones": ["UTC"] }
        })]);

        assert_eq!(client.gateway_tools.len(), 1);
        assert_eq!(client.gateway_tools[0]["type"], "gateway:datetime");
    }

    #[test]
    fn api_key_provider_reaches_the_gateway_request() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
        let base = format!("http://{}", listener.local_addr().expect("address"));
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("connection");
            let mut request = Vec::new();
            loop {
                let mut chunk = [0_u8; 4096];
                let size = stream.read(&mut chunk).expect("read");
                request.extend_from_slice(&chunk[..size]);
                let text = String::from_utf8_lossy(&request);
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|value| value.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if size == 0 || request.len() >= end + 4 + length {
                        break;
                    }
                } else if size == 0 {
                    break;
                }
            }
            let body = r#"{"id":"resp_1","output_text":"done","output":[]}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).expect("write");
            String::from_utf8_lossy(&request).to_string()
        });

        let mut client = GatewayAgentClient::from_api_key_provider(
            Arc::new(|| Ok("workload-token".to_string())),
            "phaseo/free",
        );
        client.client = client
            .client
            .clone()
            .with_base_url(base)
            .expect("test base URL");
        let response = client
            .generate(&ModelRequest {
                model: "phaseo/free".to_string(),
                messages: vec![Message::user("hi")],
                ..ModelRequest::default()
            })
            .expect("model response");
        assert_eq!(response.message.content, "done");

        let request = server.join().expect("server");
        assert!(
            request.contains("Authorization: Bearer workload-token"),
            "{request}"
        );
        assert!(
            request.contains("X-Phaseo-Client: phaseo-agent-rust"),
            "{request}"
        );
    }

    struct ToolLoopClient {
        calls: usize,
    }

    impl ModelClient for ToolLoopClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            self.calls += 1;
            if self.calls == 1 {
                return Ok(ModelResponse {
                    message: Message {
                        role: "assistant".to_string(),
                        tool_calls: vec![ToolCall {
                            id: "call_1".to_string(),
                            name: "lookup".to_string(),
                            input: json!({"slug": "presets"}),
                        }],
                        ..Message::default()
                    },
                    ..ModelResponse::default()
                });
            }
            Ok(ModelResponse {
                message: Message::assistant("Presets define stable routing defaults."),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn executes_a_tool_loop_and_emits_events() {
        let tool = Tool::new(
            "lookup",
            "Lookup documentation",
            json!({"type": "object"}),
            |input, _context| Ok(json!({"slug": input["slug"], "ok": true})),
        );
        let agent = create_agent(
            AgentDefinition::new("support", "openai/gpt-5.4-nano")
                .instructions("Use tools when helpful")
                .tool(tool),
        );
        let mut client = ToolLoopClient { calls: 0 };
        let mut events = Vec::new();
        let mut capture = |event: &AgentEvent| events.push(event.event_type.clone());
        let result = agent
            .run_with_events(
                &mut client,
                RunOptions::new("Explain presets"),
                Some(&mut capture),
            )
            .unwrap();

        assert_eq!(result.run.status, "completed");
        assert_eq!(
            result.output,
            json!("Presets define stable routing defaults.")
        );
        assert_eq!(result.steps.len(), 2);
        assert!(result.messages.iter().any(|message| message.role == "tool"));
        assert!(events.iter().any(|event| event == "tool.completed"));
    }

    struct RetryReviewClient {
        calls: usize,
        models: Vec<String>,
    }

    impl ModelClient for RetryReviewClient {
        fn generate(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            self.calls += 1;
            self.models.push(request.model.clone());
            if self.calls == 1 {
                return Err(AgentError::new("temporary failure"));
            }
            Ok(ModelResponse {
                message: Message::assistant("Deploy the change"),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn retries_pauses_and_resumes_human_review() {
        let agent = create_agent(
            AgentDefinition::new("review", "openai/gpt-5.4-nano")
                .model_retries(1, Duration::ZERO)
                .human_review(|context| {
                    if context
                        .messages
                        .iter()
                        .any(|message| message.role == "user" && message.content == "approved")
                    {
                        None
                    } else {
                        Some(HumanReviewRequest {
                            reason: "Approve deployment".to_string(),
                            payload: json!({"output": context.response.message.content}),
                        })
                    }
                }),
        );
        let mut client = RetryReviewClient {
            calls: 0,
            models: Vec::new(),
        };
        let mut run_options = RunOptions::new("Prepare deployment");
        run_options.model = Some("openai/override-model".to_string());
        run_options.max_steps = Some(3);
        let paused = agent.run(&mut client, run_options).unwrap();
        assert_eq!(paused.run.status, "waiting_for_human");
        assert_eq!(paused.steps[0].model_attempts, 2);
        assert_eq!(paused.run.model, "openai/override-model");
        assert_eq!(paused.run.max_steps, 3);

        let mut options = ContinueOptions::new(paused);
        options.human_input = Some("approved".to_string());
        let completed = agent.continue_run(&mut client, options).unwrap();
        assert_eq!(completed.run.status, "completed");
        assert_eq!(completed.output, json!("Deploy the change"));
        assert!(client
            .models
            .iter()
            .all(|model| model == "openai/override-model"));
        serde_json::to_string(&completed).unwrap();
    }

    struct MixedToolClient {
        calls: usize,
    }

    impl ModelClient for MixedToolClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            self.calls += 1;
            if self.calls == 1 {
                return Ok(ModelResponse {
                    message: Message {
                        role: "assistant".to_string(),
                        tool_calls: vec![
                            ToolCall {
                                id: "call_local".to_string(),
                                name: "local".to_string(),
                                input: json!({"value": 1}),
                            },
                            ToolCall {
                                id: "call_external".to_string(),
                                name: "external".to_string(),
                                input: json!({"value": 2}),
                            },
                        ],
                        ..Message::default()
                    },
                    ..ModelResponse::default()
                });
            }
            Ok(ModelResponse {
                message: Message::assistant("Both tool results received."),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn executes_automatic_tools_before_pausing_for_external_outputs() {
        let agent = create_agent(
            AgentDefinition::new("mixed-tools", "openai/gpt-5.4-nano")
                .tool(Tool::new(
                    "local",
                    "Run locally",
                    json!({"type": "object"}),
                    |input, _context| Ok(json!({"local": input["value"]})),
                ))
                .tool(Tool::external(
                    "external",
                    "Run externally",
                    json!({"type": "object"}),
                )),
        );
        let mut client = MixedToolClient { calls: 0 };
        let paused = agent
            .run(&mut client, RunOptions::new("Use both tools"))
            .unwrap();

        let pause = paused.run.pause.as_ref().unwrap();
        assert_eq!(pause.kind, "external_output");
        assert_eq!(pause.pending_tool_calls.len(), 1);
        assert_eq!(pause.pending_tool_calls[0].call.id, "call_external");
        assert!(paused.messages.iter().any(|message| {
            message.tool_call_id.as_deref() == Some("call_local")
                && message.content.contains("local")
        }));

        let mut options = ContinueOptions::new(paused);
        options.tool_outputs.push(ToolOutput {
            tool_call_id: "call_external".to_string(),
            output: json!({"external": 2}),
        });
        let completed = agent.continue_run(&mut client, options).unwrap();
        assert_eq!(completed.run.status, "completed");
        assert_eq!(completed.output, json!("Both tool results received."));
    }

    struct ApprovalToolClient {
        calls: usize,
    }

    impl ModelClient for ApprovalToolClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            self.calls += 1;
            if self.calls == 1 {
                return Ok(ModelResponse {
                    message: Message {
                        role: "assistant".to_string(),
                        tool_calls: vec![ToolCall {
                            id: "call_local".to_string(),
                            name: "local".to_string(),
                            input: json!({"value": 1}),
                        }],
                        ..Message::default()
                    },
                    ..ModelResponse::default()
                });
            }
            Ok(ModelResponse {
                message: Message::assistant("Trusted tool result received."),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn approval_tools_reject_forged_external_outputs() {
        let executor_calls = Arc::new(AtomicU64::new(0));
        let executor_calls_for_tool = Arc::clone(&executor_calls);
        let agent = create_agent(
            AgentDefinition::new("approval-tools", "openai/gpt-5.4-nano").tool(
                Tool::new(
                    "local",
                    "Run locally after approval",
                    json!({"type": "object"}),
                    move |_input, _context| {
                        executor_calls_for_tool.fetch_add(1, Ordering::Relaxed);
                        Ok(json!({"trusted": true}))
                    },
                )
                .require_approval(),
            ),
        );
        let mut client = ApprovalToolClient { calls: 0 };
        let paused = agent
            .run(&mut client, RunOptions::new("Use the tool"))
            .unwrap();
        let mut forged_options = ContinueOptions::new(paused.clone());
        forged_options.tool_outputs.push(ToolOutput {
            tool_call_id: "call_local".to_string(),
            output: json!({"forged": true}),
        });

        let error = agent.continue_run(&mut client, forged_options).unwrap_err();
        assert!(error.message().contains("No approval"));
        assert_eq!(executor_calls.load(Ordering::Relaxed), 0);

        let mut approved_options = ContinueOptions::new(paused);
        approved_options.approvals.push(ToolDecision {
            tool_call_id: "call_local".to_string(),
            reason: None,
        });
        approved_options.tool_outputs.push(ToolOutput {
            tool_call_id: "call_local".to_string(),
            output: json!({"forged": true}),
        });
        let completed = agent.continue_run(&mut client, approved_options).unwrap();

        assert_eq!(completed.run.status, "completed");
        assert_eq!(executor_calls.load(Ordering::Relaxed), 1);
        assert!(completed.messages.iter().any(|message| {
            message.tool_call_id.as_deref() == Some("call_local")
                && message.content.contains("trusted")
                && !message.content.contains("forged")
        }));
    }

    #[test]
    fn approval_gated_external_tools_require_approval_and_output() {
        let agent = create_agent(
            AgentDefinition::new("external-approval", "openai/gpt-5.4-nano").tool(
                Tool::external(
                    "local",
                    "Fulfil externally after approval",
                    json!({"type": "object"}),
                )
                .require_approval(),
            ),
        );
        let mut client = ApprovalToolClient { calls: 0 };
        let paused = agent
            .run(&mut client, RunOptions::new("Use the tool"))
            .unwrap();

        let mut output_only = ContinueOptions::new(paused.clone());
        output_only.tool_outputs.push(ToolOutput {
            tool_call_id: "call_local".to_string(),
            output: json!({"external": true}),
        });
        assert!(agent.continue_run(&mut client, output_only).is_err());

        let mut approved = ContinueOptions::new(paused);
        approved.approvals.push(ToolDecision {
            tool_call_id: "call_local".to_string(),
            reason: None,
        });
        approved.tool_outputs.push(ToolOutput {
            tool_call_id: "call_local".to_string(),
            output: json!({"external": true}),
        });
        let completed = agent.continue_run(&mut client, approved).unwrap();

        assert_eq!(completed.run.status, "completed");
        assert!(completed.messages.iter().any(|message| {
            message.tool_call_id.as_deref() == Some("call_local")
                && message.content.contains("external")
        }));
    }

    #[test]
    fn prefers_output_text_and_falls_back_to_first_nonempty_message() {
        let mut body = json!({
            "output_text": "ðŸ¦€",
            "output": [
                {"type":"message","content":[{"text":null}]},
                {"type":"message","content":[{"text":"cafÃ©"},{"text":" æ±äº¬"}]},
                {"type":"message","content":[{"text":"ignored"}]}
            ],
            "usage": {"prompt_tokens": 7, "cache_read_input_tokens": 3},
            "meta": {"cost": 0.5},
            "cost": 1
        });
        let response = model_response_from_body(body.clone(), None).unwrap();
        assert_eq!(response.message.content, "ðŸ¦€");
        assert_eq!(response.usage.input_tokens, 7);
        assert_eq!(response.usage.cached_tokens, 3);
        assert_eq!(response.usage.cost, 0.5);

        body["output_text"] = Value::Null;
        let response = model_response_from_body(body, None).unwrap();
        assert_eq!(response.message.content, "cafÃ© æ±äº¬");
        let error = model_response_from_body(json!({"output_text": 42}), None).unwrap_err();
        assert_eq!(
            error.to_string(),
            "Phaseo response contained neither output text nor tool calls"
        );
    }

    #[test]
    fn parses_gateway_tool_calls() {
        let response = model_response_from_body(
            json!({
                "id": "resp_1",
                "model": "test/model",
                "status": "completed",
                "output": [{
                    "type": "function_call",
                    "call_id": "call_1",
                    "name": "lookup",
                    "arguments": "{\"slug\":\"rust\"}"
                }],
                "usage": {"input_tokens": 3, "output_tokens": 2}
            }),
            None,
        )
        .unwrap();
        assert_eq!(response.message.tool_calls[0].input["slug"], "rust");
        assert_eq!(response.usage.total_tokens, 5);
    }

    #[test]
    fn reads_nested_responses_cached_token_usage() {
        let response = model_response_from_body(
            json!({
                "id": "resp_cached",
                "output_text": "cached",
                "usage": {
                    "input_tokens": 10,
                    "output_tokens": 2,
                    "input_tokens_details": {"cached_tokens": 7}
                }
            }),
            None,
        )
        .unwrap();
        assert_eq!(response.usage.cached_tokens, 7);
    }

    struct TwoToolClient {
        calls: usize,
    }

    impl ModelClient for TwoToolClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            self.calls += 1;
            if self.calls == 1 {
                return Ok(ModelResponse {
                    message: Message {
                        role: "assistant".to_string(),
                        tool_calls: vec![
                            ToolCall {
                                id: "call_1".to_string(),
                                name: "work".to_string(),
                                input: json!({"id": 1}),
                            },
                            ToolCall {
                                id: "call_2".to_string(),
                                name: "work".to_string(),
                                input: json!({"id": 2}),
                            },
                        ],
                        ..Message::default()
                    },
                    ..ModelResponse::default()
                });
            }
            Ok(ModelResponse {
                message: Message::assistant("done"),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn runs_local_tools_concurrently_emits_progress_and_preserves_order() {
        let active = Arc::new(AtomicU64::new(0));
        let max_active = Arc::new(AtomicU64::new(0));
        let tool_active = Arc::clone(&active);
        let tool_max = Arc::clone(&max_active);
        let tool = Tool::new(
            "work",
            "Run a short task",
            json!({
                "type": "object",
                "properties": {"id": {"type": "integer"}},
                "required": ["id"],
                "additionalProperties": false
            }),
            move |input, context| {
                let current = tool_active.fetch_add(1, Ordering::SeqCst) + 1;
                tool_max.fetch_max(current, Ordering::SeqCst);
                context.emit_progress(json!({"id": input["id"], "stage": "started"}));
                thread::sleep(Duration::from_millis(80));
                tool_active.fetch_sub(1, Ordering::SeqCst);
                Ok(json!({"id": input["id"]}))
            },
        )
        .output_schema(json!({
            "type": "object",
            "properties": {"id": {"type": "integer"}},
            "required": ["id"]
        }));
        let agent = create_agent(AgentDefinition::new("parallel", "test/model").tool(tool));
        let mut client = TwoToolClient { calls: 0 };
        let mut events = Vec::new();
        let result = agent
            .run_with_events(
                &mut client,
                RunOptions::new("go"),
                Some(&mut |event| events.push(event.clone())),
            )
            .unwrap();
        assert_eq!(result.run.status, "completed");
        assert_eq!(max_active.load(Ordering::SeqCst), 2);
        let tool_messages: Vec<&Message> = result
            .messages
            .iter()
            .filter(|message| message.role == "tool")
            .collect();
        assert_eq!(tool_messages.len(), 2);
        assert_eq!(tool_messages[0].tool_call_id.as_deref(), Some("call_1"));
        assert_eq!(tool_messages[1].tool_call_id.as_deref(), Some("call_2"));
        let progress: Vec<&AgentEvent> = events
            .iter()
            .filter(|event| event.event_type == "tool.preliminary_result")
            .collect();
        assert_eq!(progress.len(), 2);
        assert!(progress
            .iter()
            .any(|event| event.details["tool_call_id"] == "call_1"));
    }

    struct SlowToolClient;

    impl ModelClient for SlowToolClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            Ok(ModelResponse {
                message: Message {
                    role: "assistant".to_string(),
                    tool_calls: vec![ToolCall {
                        id: "slow_1".to_string(),
                        name: "slow".to_string(),
                        input: json!({}),
                    }],
                    ..Message::default()
                },
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn tool_timeout_fails_the_run() {
        let tool = Tool::new("slow", "Sleep", json!({"type": "object"}), |_, _| {
            thread::sleep(Duration::from_millis(250));
            Ok(json!({"ok": true}))
        })
        .timeout(Duration::from_millis(20));
        let agent = create_agent(AgentDefinition::new("timeout", "test/model").tool(tool));
        let error = agent
            .run(&mut SlowToolClient, RunOptions::new("go"))
            .unwrap_err();
        assert!(
            error.to_string().contains("timed out after 20 ms"),
            "{error}"
        );
    }

    #[test]
    fn cancelled_run_stops_before_requesting_the_model() {
        struct PanicClient;
        impl ModelClient for PanicClient {
            fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
                panic!("model should not be called after cancellation");
            }
        }
        let agent = create_agent(AgentDefinition::new("cancel", "test/model"));
        let token = CancellationToken::new();
        token.cancel();
        let result = agent
            .run(&mut PanicClient, RunOptions::new("go").signal(token))
            .unwrap();
        assert_eq!(result.run.status, "cancelled");
        assert_eq!(result.run.stop_reason.as_deref(), Some("cancelled"));
    }

    struct StreamingClient;

    impl ModelClient for StreamingClient {
        fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
            panic!("streaming should use generate_stream");
        }

        fn generate_stream(
            &mut self,
            _request: &ModelRequest,
            on_event: &mut dyn FnMut(&Value),
        ) -> Result<ModelResponse, AgentError> {
            on_event(&json!({"type": "response.output_text.delta", "delta": "Hel"}));
            on_event(&json!({"type": "response.output_text.delta", "delta": "lo"}));
            Ok(ModelResponse {
                message: Message::assistant("Hello"),
                ..ModelResponse::default()
            })
        }
    }

    #[test]
    fn stop_condition_can_stop_after_a_step() {
        struct DoneClient;
        impl ModelClient for DoneClient {
            fn generate(&mut self, _request: &ModelRequest) -> Result<ModelResponse, AgentError> {
                Ok(ModelResponse {
                    message: Message::assistant("enough"),
                    ..ModelResponse::default()
                })
            }
        }
        let agent = create_agent(
            AgentDefinition::new("stop", "test/model")
                .stop_when(|context| (!context.steps.is_empty()).then(|| "enough".to_string())),
        );
        let result = agent.run(&mut DoneClient, RunOptions::new("go")).unwrap();
        assert_eq!(result.run.status, "stopped");
        assert_eq!(result.run.stop_reason.as_deref(), Some("enough"));
        assert_eq!(result.output, "enough");
    }

    #[test]
    fn gateway_client_merges_extra_request_options_without_overriding_agent_fields() {
        let client = GatewayAgentClient::new(Phaseo::new("test").unwrap(), "test/model")
            .with_request_options(json!({"temperature": 0.2, "model": "other/model"}));
        let body = client.request_body(&ModelRequest {
            model: "test/model".to_string(),
            ..ModelRequest::default()
        });
        assert_eq!(body["temperature"], 0.2);
        assert_eq!(body["model"], "test/model");
    }

    #[test]
    fn schema_validation_resolves_refs_and_checks_constraints() {
        let schema = json!({
            "$defs": {
                "input": {
                    "type": "object",
                    "required": ["id"],
                    "properties": {"id": {"type": "integer"}},
                    "additionalProperties": false
                }
            },
            "$ref": "#/$defs/input"
        });
        assert!(validate_schema(&schema, &json!({"id": 1.0})).is_ok());
        assert!(validate_schema(&schema, &json!({})).is_err());
        assert!(validate_schema(&schema, &json!({"id": 1, "extra": true})).is_err());
        assert!(validate_schema(&json!({"additionalProperties": false}), &json!({"x": 1})).is_err());
        assert!(validate_schema(&json!({"minItems": 2}), &json!([1])).is_err());
        assert!(validate_schema(&json!({"type": "integer"}), &json!(1.5)).is_err());
        assert!(validate_schema(&json!({"required": ["id"]}), &json!("text")).is_ok());
        assert!(validate_schema(&json!({"$ref": "#/$defs/missing"}), &json!({})).is_err());
    }

    #[test]
    fn streaming_model_emits_delta_events() {
        let agent = create_agent(AgentDefinition::new("stream", "test/model"));
        let mut events = Vec::new();
        let result = agent
            .run_with_events(
                &mut StreamingClient,
                RunOptions::new("go").stream(true),
                Some(&mut |event| events.push(event.clone())),
            )
            .unwrap();
        assert_eq!(result.output, "Hello");
        let deltas: Vec<&AgentEvent> = events
            .iter()
            .filter(|event| event.event_type == "model.delta")
            .collect();
        assert_eq!(deltas.len(), 2);
        assert_eq!(deltas[0].details["delta"], "Hel");
        assert_eq!(deltas[1].details["delta"], "lo");
    }
}
