use std::collections::HashMap;
use std::env;
use std::error::Error;
use std::fmt;
use std::io::Read;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::Value;
use url::{Host, Url};

use crate::auth::ApiKeyProvider;
use crate::streaming::EventStream;
use crate::uploads::{encode_multipart, File};

const DEFAULT_BASE_URL: &str = "https://api.phaseo.app/v1";

#[derive(Clone, Debug, PartialEq)]
pub struct PhaseoResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Value,
    pub request_id: Option<String>,
    pub trace_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PhaseoBytesResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
    pub request_id: Option<String>,
    pub trace_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PhaseoError {
    pub message: String,
    pub status: Option<u16>,
    pub headers: Box<HashMap<String, String>>,
    pub body: Option<Box<Value>>,
    pub code: Option<Box<str>>,
    pub request_id: Option<Box<str>>,
    pub trace_url: Option<Box<str>>,
    pub retry_after: Option<Box<str>>,
}

impl PhaseoError {
    pub(crate) fn configuration(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status: None,
            headers: Box::new(HashMap::new()),
            body: None,
            code: None,
            request_id: None,
            trace_url: None,
            retry_after: None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct RequestOptions {
    pub headers: HashMap<String, String>,
    pub timeout: Option<Duration>,
    pub max_retries: Option<u32>,
    pub idempotency_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RequestEvent {
    pub method: String,
    pub path: String,
    pub attempt: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResponseEvent {
    pub method: String,
    pub path: String,
    pub attempt: u32,
    pub status: u16,
    pub headers: HashMap<String, String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RetryEvent {
    pub method: String,
    pub path: String,
    pub attempt: u32,
    pub status: Option<u16>,
    pub delay: Duration,
}

pub type RequestHook = Arc<dyn Fn(&RequestEvent) + Send + Sync>;
pub type ResponseHook = Arc<dyn Fn(&ResponseEvent) + Send + Sync>;
pub type RetryHook = Arc<dyn Fn(&RetryEvent) + Send + Sync>;

impl fmt::Display for PhaseoError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.status {
            Some(status) => write!(
                formatter,
                "Phaseo request failed ({status}): {}",
                self.message
            ),
            None => formatter.write_str(&self.message),
        }
    }
}

impl Error for PhaseoError {}

#[derive(Clone)]
enum Credential {
    Key(String),
    Provider(ApiKeyProvider),
}

/// Authenticated Phaseo Gateway client.
#[derive(Clone)]
pub struct Phaseo {
    api_key: Credential,
    base_url: String,
    headers: HashMap<String, String>,
    agent: ureq::Agent,
    timeout: Duration,
    max_retries: u32,
    on_request: Option<RequestHook>,
    on_response: Option<ResponseHook>,
    on_retry: Option<RetryHook>,
}

impl fmt::Debug for Phaseo {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let header_names: Vec<&str> = self.headers.keys().map(String::as_str).collect();
        formatter
            .debug_struct("Phaseo")
            .field("api_key", &"[REDACTED]")
            .field("base_url", &self.base_url)
            .field("header_names", &header_names)
            .finish_non_exhaustive()
    }
}

impl Phaseo {
    pub fn new(api_key: impl Into<String>) -> Result<Self, PhaseoError> {
        let api_key = api_key.into();
        if api_key.trim().is_empty() {
            return Err(PhaseoError::configuration(
                "Phaseo API key must not be empty",
            ));
        }
        Ok(Self::with_credential(Credential::Key(api_key)))
    }

    /// Builds a client that asks `provider` for the credential before every request and
    /// retry: an API key, or a short-lived token such as a GitHub Actions or Vercel OIDC
    /// token for a trusted workload (see [`crate::auth`]). The result is trimmed and sent as
    /// `Authorization: Bearer <credential>`; an empty result fails the request before it is
    /// sent. Requests that set their own `Authorization` header keep it.
    pub fn from_api_key_provider(provider: ApiKeyProvider) -> Self {
        Self::with_credential(Credential::Provider(provider))
    }

    fn with_credential(api_key: Credential) -> Self {
        Self {
            api_key,
            base_url: DEFAULT_BASE_URL.to_string(),
            headers: HashMap::new(),
            agent: ureq::AgentBuilder::new().build(),
            timeout: Duration::from_secs(60),
            max_retries: 0,
            on_request: None,
            on_response: None,
            on_retry: None,
        }
    }

    pub fn from_env() -> Result<Self, PhaseoError> {
        let api_key = env::var("PHASEO_API_KEY")
            .map_err(|_| PhaseoError::configuration("PHASEO_API_KEY is required"))?;
        let mut client = Self::new(api_key)?;
        if let Ok(base_url) = env::var("PHASEO_BASE_URL") {
            client = client.with_base_url(base_url)?;
        }
        Ok(client)
    }

    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Result<Self, PhaseoError> {
        let base_url = base_url.into();
        let parsed = Url::parse(&base_url)
            .map_err(|_| PhaseoError::configuration("Phaseo base URL must be a valid URL"))?;
        let is_https = parsed.scheme() == "https" && parsed.host().is_some();
        let is_loopback_http = parsed.scheme() == "http"
            && match parsed.host() {
                Some(Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
                Some(Host::Ipv4(address)) => address.is_loopback(),
                Some(Host::Ipv6(address)) => address.is_loopback(),
                None => false,
            };
        if !is_https && !is_loopback_http {
            return Err(PhaseoError::configuration(
                "Phaseo base URL must use HTTPS (HTTP is allowed only for localhost)",
            ));
        }
        self.base_url = parsed.as_str().trim_end_matches('/').to_string();
        Ok(self)
    }

    /// The API base URL, for example `https://api.phaseo.app/v1`.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.insert(name.into(), value.into());
        self
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn with_max_retries(mut self, max_retries: u32) -> Self {
        self.max_retries = max_retries;
        self
    }

    pub fn with_request_hooks(
        mut self,
        on_request: Option<RequestHook>,
        on_response: Option<ResponseHook>,
        on_retry: Option<RetryHook>,
    ) -> Self {
        self.on_request = on_request;
        self.on_response = on_response;
        self.on_retry = on_retry;
        self
    }

    pub fn chat_completions(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/chat/completions", request)
    }

    pub fn responses(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/responses", request)
    }

    /// Opens an SSE stream for `/responses` with `"stream": true` forced on.
    pub fn stream_responses(&self, request: &Value) -> Result<EventStream, PhaseoError> {
        let payload = with_stream(request)?;
        self.open_stream("/responses", &payload)
    }

    /// Opens an SSE stream for `/chat/completions` with `"stream": true` forced on.
    pub fn stream_chat(&self, request: &Value) -> Result<EventStream, PhaseoError> {
        let payload = with_stream(request)?;
        self.open_stream("/chat/completions", &payload)
    }

    /// Opens an SSE stream for `/messages` with `"stream": true` forced on.
    pub fn stream_messages(&self, request: &Value) -> Result<EventStream, PhaseoError> {
        let payload = with_stream(request)?;
        self.open_stream("/messages", &payload)
    }

    pub fn get(&self, path: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.request("GET", path, None, &RequestOptions::default())
    }

    /// Sends a GET request and returns the raw response bytes, for audio, video
    /// and file content endpoints.
    pub fn get_bytes(&self, path: &str) -> Result<PhaseoBytesResponse, PhaseoError> {
        self.request_bytes("GET", path, None, &RequestOptions::default())
    }

    /// Sends a POST request and returns the raw response bytes.
    pub fn post_bytes(
        &self,
        path: &str,
        request: &Value,
    ) -> Result<PhaseoBytesResponse, PhaseoError> {
        self.request_bytes("POST", path, Some(request), &RequestOptions::default())
    }

    pub fn request_bytes(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        options: &RequestOptions,
    ) -> Result<PhaseoBytesResponse, PhaseoError> {
        let url = format!("{}{}", self.base_url, normalized_path(path));
        let prepared = body.map(|value| {
            (
                "application/json".to_string(),
                value.to_string().into_bytes(),
            )
        });
        self.request_bytes_url_prepared(method, &url, prepared, options)
    }

    pub fn delete(&self, path: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.request("DELETE", path, None, &RequestOptions::default())
    }

    pub fn patch(&self, path: &str, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.request("PATCH", path, Some(request), &RequestOptions::default())
    }

    pub fn put(&self, path: &str, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.request("PUT", path, Some(request), &RequestOptions::default())
    }

    /// Sends a multipart/form-data request with `file` in the "file" part and the
    /// non-file fields from `fields`.
    pub fn post_multipart(
        &self,
        path: &str,
        fields: &Value,
        file: &File,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let (content_type, body) = encode_multipart(fields, "file", file)?;
        let url = format!("{}{}", self.base_url, normalized_path(path));
        self.request_url_prepared(
            "POST",
            &url,
            Some((content_type, body)),
            &RequestOptions::default(),
        )
    }

    /// Transcribes audio. `request` carries the non-file fields (model, language, ...);
    /// `file` is sent as the multipart "file" part.
    pub fn create_transcription(
        &self,
        request: &Value,
        file: &File,
    ) -> Result<PhaseoResponse, PhaseoError> {
        self.post_multipart("/audio/transcriptions", request, file)
    }

    /// Translates audio to English. `request` carries the non-file fields; `file` is
    /// sent as the multipart "file" part.
    pub fn create_translation(
        &self,
        request: &Value,
        file: &File,
    ) -> Result<PhaseoResponse, PhaseoError> {
        self.post_multipart("/audio/translations", request, file)
    }

    /// Uploads a batch input file to `/batches/files`.
    pub fn upload_file(
        &self,
        file: &File,
        purpose: Option<&str>,
        model: Option<&str>,
        provider: Option<&str>,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let mut fields = serde_json::Map::new();
        if let Some(purpose) = purpose.filter(|value| !value.trim().is_empty()) {
            fields.insert("purpose".to_string(), Value::String(purpose.to_string()));
        }
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
            query.append_pair("model", model);
        }
        if let Some(provider) = provider.filter(|value| !value.trim().is_empty()) {
            query.append_pair("provider", provider);
        }
        let query = query.finish();
        let path = if query.is_empty() {
            "/batches/files".to_string()
        } else {
            format!("/batches/files?{query}")
        };
        self.post_multipart(&path, &Value::Object(fields), file)
    }

    /// Returns live, provider-specific endpoint metadata for a model.
    pub fn model_endpoint_capabilities(
        &self,
        model_id: &str,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let mut parts = model_id.trim().splitn(2, '/');
        let author = parts.next().unwrap_or("");
        let slug = parts.next().unwrap_or("");
        if author.is_empty() || slug.is_empty() {
            return Err(PhaseoError::configuration(
                "model ID must use author/slug format",
            ));
        }
        let mut url = Url::parse(&self.base_url)
            .map_err(|_| PhaseoError::configuration("Phaseo base URL must be a valid URL"))?;
        {
            let mut segments = url.path_segments_mut().map_err(|_| {
                PhaseoError::configuration("Phaseo base URL cannot be used for model endpoints")
            })?;
            segments
                .pop_if_empty()
                .push("models")
                .push(author)
                .push(slug)
                .push("endpoints");
        }
        self.request_url("GET", url.as_str(), None, &RequestOptions::default())
    }

    /// Fetches endpoint metadata and evaluates the supplied parameter values.
    pub fn check_model_parameters(
        &self,
        model_id: &str,
        values: &HashMap<String, Value>,
        options: &crate::ParameterSupportOptions,
    ) -> Result<Value, PhaseoError> {
        let response = self.model_endpoint_capabilities(model_id)?;
        Ok(crate::check_parameter_support(
            &response.body,
            values,
            options,
        ))
    }

    /// Validates all non-structural fields in a complete request against live routes.
    pub fn preflight_request(
        &self,
        request: &Value,
        options: &crate::ParameterSupportOptions,
    ) -> Result<Value, PhaseoError> {
        let object = request
            .as_object()
            .ok_or_else(|| PhaseoError::configuration("preflight requires an object request"))?;
        let model_id = object
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if model_id.is_empty() {
            return Err(PhaseoError::configuration(
                "preflight requires request model",
            ));
        }
        let structural = [
            "model",
            "input",
            "messages",
            "prompt",
            "contents",
            "provider",
            "providers",
            "routing",
            "metadata",
            "session_id",
            "app",
            "webhook",
            "idempotency_key",
        ];
        let values: HashMap<String, Value> = object
            .iter()
            .filter(|(name, value)| !value.is_null() && !structural.contains(&name.as_str()))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        let support = self.check_model_parameters(model_id, &values, options)?;
        Ok(serde_json::json!({
            "ok": support.get("ok").and_then(Value::as_bool).unwrap_or(false),
            "model_id": model_id,
            "checked_parameters": values,
            "parameter_support": support,
        }))
    }

    pub fn post(&self, path: &str, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.request("POST", path, Some(request), &RequestOptions::default())
    }

    pub fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        options: &RequestOptions,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let url = format!("{}{}", self.base_url, normalized_path(path));
        self.request_url(method, &url, body, options)
    }

    fn request_url(
        &self,
        method: &str,
        url: &str,
        body: Option<&Value>,
        options: &RequestOptions,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let prepared = body.map(|value| {
            (
                "application/json".to_string(),
                value.to_string().into_bytes(),
            )
        });
        self.request_url_prepared(method, url, prepared, options)
    }

    fn request_url_prepared(
        &self,
        method: &str,
        url: &str,
        body: Option<(String, Vec<u8>)>,
        options: &RequestOptions,
    ) -> Result<PhaseoResponse, PhaseoError> {
        let method = method.to_uppercase();
        let path = Url::parse(url)
            .map(|parsed| parsed.path().to_string())
            .unwrap_or_else(|_| url.to_string());
        let max_retries = if method == "GET" || method == "HEAD" {
            options.max_retries.unwrap_or(self.max_retries)
        } else {
            0
        };
        let mut attempt = 0;
        loop {
            let authorization = self.authorization(options)?;
            let mut builder = self.agent.request(&method, url);
            if let Some(authorization) = &authorization {
                builder = builder.set("Authorization", authorization);
            }
            builder = builder
                .set("X-Phaseo-Client", "phaseo-rust")
                .set("X-Phaseo-Client-Version", env!("CARGO_PKG_VERSION"))
                .set(
                    "User-Agent",
                    concat!("phaseo-rust/", env!("CARGO_PKG_VERSION")),
                )
                .timeout(options.timeout.unwrap_or(self.timeout));
            if let Some((content_type, _)) = &body {
                builder = builder.set("Content-Type", content_type);
            }
            for (name, value) in self.headers.iter().chain(options.headers.iter()) {
                builder = builder.set(name, value);
            }
            if let Some(key) = &options.idempotency_key {
                builder = builder.set("Idempotency-Key", key);
            }
            if let Some(hook) = &self.on_request {
                hook(&RequestEvent {
                    method: method.clone(),
                    path: path.clone(),
                    attempt,
                });
            }
            let result = match &body {
                Some((_, bytes)) => builder.send_bytes(bytes),
                None => builder.call(),
            };
            let status = match &result {
                Ok(response) => Some(response.status()),
                Err(ureq::Error::Status(status, _)) => Some(*status),
                Err(ureq::Error::Transport(_)) => None,
            };
            let should_retry =
                attempt < max_retries && status.map(retryable_status).unwrap_or(true);
            if should_retry {
                let retry_after = match &result {
                    Ok(response) => response.header("retry-after"),
                    Err(ureq::Error::Status(_, response)) => response.header("retry-after"),
                    Err(ureq::Error::Transport(_)) => None,
                };
                let delay = retry_delay(retry_after, attempt);
                if let Some(hook) = &self.on_retry {
                    hook(&RetryEvent {
                        method: method.clone(),
                        path: path.clone(),
                        attempt: attempt + 1,
                        status,
                        delay,
                    });
                }
                if !delay.is_zero() {
                    thread::sleep(delay);
                }
                attempt += 1;
                continue;
            }
            if let (Some(hook), Some(status)) = (&self.on_response, status) {
                let headers = match &result {
                    Ok(response) => response_headers(response),
                    Err(ureq::Error::Status(_, response)) => response_headers(response),
                    Err(ureq::Error::Transport(_)) => HashMap::new(),
                };
                hook(&ResponseEvent {
                    method: method.clone(),
                    path: path.clone(),
                    attempt,
                    status,
                    headers,
                });
            }
            return parse_response(result);
        }
    }

    fn request_bytes_url_prepared(
        &self,
        method: &str,
        url: &str,
        body: Option<(String, Vec<u8>)>,
        options: &RequestOptions,
    ) -> Result<PhaseoBytesResponse, PhaseoError> {
        let method = method.to_uppercase();
        let path = Url::parse(url)
            .map(|parsed| parsed.path().to_string())
            .unwrap_or_else(|_| url.to_string());
        let max_retries = if method == "GET" || method == "HEAD" {
            options.max_retries.unwrap_or(self.max_retries)
        } else {
            0
        };
        let mut attempt = 0;
        loop {
            let authorization = self.authorization(options)?;
            let mut builder = self.agent.request(&method, url);
            if let Some(authorization) = &authorization {
                builder = builder.set("Authorization", authorization);
            }
            builder = builder
                .set("X-Phaseo-Client", "phaseo-rust")
                .set("X-Phaseo-Client-Version", env!("CARGO_PKG_VERSION"))
                .set(
                    "User-Agent",
                    concat!("phaseo-rust/", env!("CARGO_PKG_VERSION")),
                )
                .timeout(options.timeout.unwrap_or(self.timeout));
            if let Some((content_type, _)) = &body {
                builder = builder.set("Content-Type", content_type);
            }
            for (name, value) in self.headers.iter().chain(options.headers.iter()) {
                builder = builder.set(name, value);
            }
            if let Some(key) = &options.idempotency_key {
                builder = builder.set("Idempotency-Key", key);
            }
            if let Some(hook) = &self.on_request {
                hook(&RequestEvent {
                    method: method.clone(),
                    path: path.clone(),
                    attempt,
                });
            }
            let result = match &body {
                Some((_, bytes)) => builder.send_bytes(bytes),
                None => builder.call(),
            };
            let status = match &result {
                Ok(response) => Some(response.status()),
                Err(ureq::Error::Status(status, _)) => Some(*status),
                Err(ureq::Error::Transport(_)) => None,
            };
            let should_retry =
                attempt < max_retries && status.map(retryable_status).unwrap_or(true);
            if should_retry {
                let retry_after = match &result {
                    Ok(response) => response.header("retry-after"),
                    Err(ureq::Error::Status(_, response)) => response.header("retry-after"),
                    Err(ureq::Error::Transport(_)) => None,
                };
                let delay = retry_delay(retry_after, attempt);
                if let Some(hook) = &self.on_retry {
                    hook(&RetryEvent {
                        method: method.clone(),
                        path: path.clone(),
                        attempt: attempt + 1,
                        status,
                        delay,
                    });
                }
                if !delay.is_zero() {
                    thread::sleep(delay);
                }
                attempt += 1;
                continue;
            }
            if let (Some(hook), Some(status)) = (&self.on_response, status) {
                let headers = match &result {
                    Ok(response) => response_headers(response),
                    Err(ureq::Error::Status(_, response)) => response_headers(response),
                    Err(ureq::Error::Transport(_)) => HashMap::new(),
                };
                hook(&ResponseEvent {
                    method: method.clone(),
                    path: path.clone(),
                    attempt,
                    status,
                    headers,
                });
            }
            return match result {
                Ok(response) => {
                    let status = response.status();
                    let headers = response_headers(&response);
                    let request_id = headers.get("x-request-id").cloned();
                    let trace_url = request_trace_url(request_id.as_deref());
                    let mut bytes = Vec::new();
                    response
                        .into_reader()
                        .read_to_end(&mut bytes)
                        .map_err(|error| PhaseoError {
                            message: format!("Phaseo response read error: {error}"),
                            status: Some(status),
                            headers: Box::new(headers.clone()),
                            body: None,
                            code: None,
                            request_id: request_id.clone().map(String::into_boxed_str),
                            trace_url: trace_url.clone().map(String::into_boxed_str),
                            retry_after: headers
                                .get("retry-after")
                                .map(|value| value.clone().into_boxed_str()),
                        })?;
                    Ok(PhaseoBytesResponse {
                        status,
                        headers,
                        body: bytes,
                        request_id,
                        trace_url,
                    })
                }
                Err(ureq::Error::Status(status, response)) => {
                    Err(error_from_status(status, response))
                }
                Err(ureq::Error::Transport(error)) => Err(PhaseoError {
                    message: format!("Phaseo transport error: {error}"),
                    status: None,
                    headers: Box::new(HashMap::new()),
                    body: None,
                    code: None,
                    request_id: None,
                    trace_url: None,
                    retry_after: None,
                }),
            };
        }
    }

    fn open_stream(&self, path: &str, request: &Value) -> Result<EventStream, PhaseoError> {
        let authorization = self.authorization(&RequestOptions::default())?;
        let url = format!("{}{}", self.base_url, normalized_path(path));
        let mut builder = self.agent.post(&url);
        if let Some(authorization) = &authorization {
            builder = builder.set("Authorization", authorization);
        }
        builder = builder
            .set("X-Phaseo-Client", "phaseo-rust")
            .set("X-Phaseo-Client-Version", env!("CARGO_PKG_VERSION"))
            .set(
                "User-Agent",
                concat!("phaseo-rust/", env!("CARGO_PKG_VERSION")),
            )
            .set("Content-Type", "application/json")
            .timeout(self.timeout);
        for (name, value) in &self.headers {
            builder = builder.set(name, value);
        }
        if let Some(hook) = &self.on_request {
            hook(&RequestEvent {
                method: "POST".to_string(),
                path: normalized_path(path),
                attempt: 0,
            });
        }
        match builder.send_bytes(request.to_string().as_bytes()) {
            Ok(response) => {
                let status = response.status();
                let headers = response_headers(&response);
                let request_id = headers.get("x-request-id").cloned();
                if let Some(hook) = &self.on_response {
                    hook(&ResponseEvent {
                        method: "POST".to_string(),
                        path: normalized_path(path),
                        attempt: 0,
                        status,
                        headers,
                    });
                }
                Ok(EventStream::new(response.into_reader(), request_id))
            }
            Err(ureq::Error::Status(status, response)) => {
                let headers = response_headers(&response);
                if let Some(hook) = &self.on_response {
                    hook(&ResponseEvent {
                        method: "POST".to_string(),
                        path: normalized_path(path),
                        attempt: 0,
                        status,
                        headers,
                    });
                }
                Err(error_from_status(status, response))
            }
            Err(ureq::Error::Transport(error)) => Err(PhaseoError {
                message: format!("Phaseo transport error: {error}"),
                status: None,
                headers: Box::new(HashMap::new()),
                body: None,
                code: None,
                request_id: None,
                trace_url: None,
                retry_after: None,
            }),
        }
    }

    /// The Authorization value for one attempt. A provider is skipped when the client or
    /// request already sets Authorization; a static key is always set and those headers
    /// override it, as before.
    fn authorization(&self, options: &RequestOptions) -> Result<Option<String>, PhaseoError> {
        let provider = match &self.api_key {
            Credential::Key(key) => return Ok(Some(format!("Bearer {key}"))),
            Credential::Provider(provider) => provider,
        };
        let has_authorization = self
            .headers
            .keys()
            .chain(options.headers.keys())
            .any(|name| name.eq_ignore_ascii_case("authorization"));
        if has_authorization {
            return Ok(None);
        }
        let credential = provider().map_err(|error| match error.downcast::<PhaseoError>() {
            Ok(error) => *error,
            Err(error) => {
                PhaseoError::configuration(format!("Phaseo API key provider failed: {error}"))
            }
        })?;
        let credential = credential.trim();
        if credential.is_empty() {
            return Err(PhaseoError::configuration(
                "The API key provider returned an empty credential",
            ));
        }
        Ok(Some(format!("Bearer {credential}")))
    }
}

fn normalized_path(path: &str) -> String {
    if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    }
}

fn with_stream(request: &Value) -> Result<Value, PhaseoError> {
    let mut payload = request
        .as_object()
        .cloned()
        .ok_or_else(|| PhaseoError::configuration("streaming request must be a JSON object"))?;
    payload.insert("stream".to_string(), Value::Bool(true));
    Ok(Value::Object(payload))
}

fn error_from_status(status: u16, response: ureq::Response) -> PhaseoError {
    let headers = response_headers(&response);
    let request_id = headers.get("x-request-id").cloned();
    let trace_url = request_trace_url(request_id.as_deref());
    let raw = response.into_string().unwrap_or_default();
    let body = parse_json_body(&raw);
    let message = body
        .pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| body.get("message").and_then(Value::as_str))
        .unwrap_or("Phaseo returned an error")
        .to_string();
    PhaseoError {
        message,
        status: Some(status),
        code: body
            .pointer("/error/code")
            .and_then(Value::as_str)
            .or_else(|| body.get("code").and_then(Value::as_str))
            .or_else(|| body.get("error").and_then(Value::as_str))
            .map(Into::into),
        request_id: request_id.map(String::into_boxed_str),
        trace_url: trace_url.map(String::into_boxed_str),
        retry_after: headers
            .get("retry-after")
            .map(|value| value.clone().into_boxed_str()),
        headers: Box::new(headers),
        body: Some(Box::new(body)),
    }
}

fn request_trace_url(request_id: Option<&str>) -> Option<String> {
    request_id.map(|id| {
        format!(
            "https://phaseo.app/settings/usage/logs/requests/{}",
            url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>()
        )
    })
}

fn parse_response(
    result: Result<ureq::Response, ureq::Error>,
) -> Result<PhaseoResponse, PhaseoError> {
    match result {
        Ok(response) => {
            let status = response.status();
            let headers = response_headers(&response);
            let request_id = headers.get("x-request-id").cloned();
            let trace_url = request_trace_url(request_id.as_deref());
            let raw = response.into_string().map_err(|error| PhaseoError {
                message: error.to_string(),
                status: Some(status),
                headers: Box::new(headers.clone()),
                body: None,
                code: None,
                request_id: request_id.clone().map(String::into_boxed_str),
                trace_url: trace_url.clone().map(String::into_boxed_str),
                retry_after: headers
                    .get("retry-after")
                    .cloned()
                    .map(String::into_boxed_str),
            })?;
            let body = parse_json_body(&raw);
            Ok(PhaseoResponse {
                status,
                headers,
                body,
                request_id,
                trace_url,
            })
        }
        Err(ureq::Error::Status(status, response)) => {
            let headers = response_headers(&response);
            let request_id = headers.get("x-request-id").cloned();
            let trace_url = request_trace_url(request_id.as_deref());
            let raw = response.into_string().unwrap_or_default();
            let body = parse_json_body(&raw);
            let message = body
                .pointer("/error/message")
                .and_then(Value::as_str)
                .or_else(|| body.get("message").and_then(Value::as_str))
                .unwrap_or("Phaseo returned an error")
                .to_string();
            Err(PhaseoError {
                message,
                status: Some(status),
                // `error` is the error object; older responses sent the code string there.
                code: body
                    .pointer("/error/code")
                    .and_then(Value::as_str)
                    .or_else(|| body.get("code").and_then(Value::as_str))
                    .or_else(|| body.get("error").and_then(Value::as_str))
                    .map(Into::into),
                request_id: request_id.map(String::into_boxed_str),
                trace_url: trace_url.map(String::into_boxed_str),
                retry_after: headers
                    .get("retry-after")
                    .map(|value| value.clone().into_boxed_str()),
                headers: Box::new(headers),
                body: Some(Box::new(body)),
            })
        }
        Err(ureq::Error::Transport(error)) => Err(PhaseoError {
            message: format!("Phaseo transport error: {error}"),
            status: None,
            headers: Box::new(HashMap::new()),
            body: None,
            code: None,
            request_id: None,
            trace_url: None,
            retry_after: None,
        }),
    }
}

fn response_headers(response: &ureq::Response) -> HashMap<String, String> {
    // ureq returns owned, lowercase names, including duplicates.
    let names = response.headers_names();
    let mut headers = HashMap::with_capacity(names.len());
    for name in names {
        if let Some(value) = response.header(&name) {
            headers.insert(name, value.to_owned());
        }
    }
    headers
}

fn retryable_status(status: u16) -> bool {
    matches!(status, 408 | 429 | 500 | 502 | 503 | 504)
}

fn retry_delay(retry_after: Option<&str>, attempt: u32) -> Duration {
    if let Some(seconds) = retry_after.and_then(|value| value.parse::<f64>().ok()) {
        return Duration::from_secs_f64(seconds.clamp(0.0, 60.0));
    }
    Duration::from_millis((250_u64.saturating_mul(2_u64.saturating_pow(attempt))).min(8_000))
}

fn parse_json_body(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| Value::String(raw.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{headers, serve};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    #[test]
    fn rejects_insecure_remote_base_urls() {
        let error = Phaseo::new("test")
            .unwrap()
            .with_base_url("http://example.com/v1")
            .unwrap_err();
        assert!(error.message.contains("HTTPS"));
    }

    #[test]
    fn rejects_hosts_that_only_start_with_localhost() {
        let error = Phaseo::new("test")
            .unwrap()
            .with_base_url("http://localhost.attacker.example/v1")
            .unwrap_err();
        assert!(error.message.contains("HTTPS"));
    }

    #[test]
    fn permits_exact_loopback_http_urls() {
        Phaseo::new("test")
            .unwrap()
            .with_base_url("http://localhost:8787/v1")
            .unwrap();
        Phaseo::new("test")
            .unwrap()
            .with_base_url("http://[::1]:8787/v1")
            .unwrap();
    }

    #[test]
    fn debug_output_redacts_the_api_key() {
        let output = format!(
            "{:?}",
            Phaseo::new("secret-value")
                .unwrap()
                .with_header("x-extra-token", "other-secret")
        );
        assert!(!output.contains("secret-value"));
        assert!(!output.contains("other-secret"));
        assert!(output.contains("[REDACTED]"));
        assert!(output.contains("x-extra-token"));
    }

    #[test]
    fn reads_the_error_object_and_the_older_code_string() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let bodies = [
            r#"{"error":{"code":"validation_error","message":"Unknown parameter: foo","type":"invalid_request_error","param":"foo"},"code":"validation_error"}"#,
            r#"{"error":"validation_error","message":"Unknown parameter: foo"}"#,
        ];
        let server = thread::spawn(move || {
            for body in bodies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                while !String::from_utf8_lossy(&request).contains("\r\n\r\n") {
                    let mut chunk = [0_u8; 1024];
                    let size = stream.read(&mut chunk).unwrap();
                    request.extend_from_slice(&chunk[..size]);
                }
                let response = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).unwrap();
            }
        });

        let client = Phaseo::new("test")
            .unwrap()
            .with_base_url(format!("http://{address}"))
            .unwrap();
        for _ in 0..2 {
            let error = client
                .request("GET", "/models", None, &RequestOptions::default())
                .unwrap_err();
            assert_eq!(error.status, Some(400));
            assert_eq!(error.message, "Unknown parameter: foo");
            assert_eq!(error.code.as_deref(), Some("validation_error"));
        }
        server.join().unwrap();
    }

    #[test]
    fn response_headers_keep_the_first_value_for_repeated_names() {
        let response: ureq::Response = "HTTP/1.1 200 OK\r\nX-Test: first\r\nx-test: second\r\n\r\n"
            .parse()
            .unwrap();
        let headers = response_headers(&response);
        assert_eq!(headers.len(), 1);
        assert_eq!(headers["x-test"], "first");
    }

    #[test]
    fn core_transport_contract_preserves_metadata_and_retries_safe_reads_only() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let server_captured = Arc::clone(&captured);
        let server = thread::spawn(move || {
            let responses = [
                "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Request-Id: req/rust\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nX-Request-Id: req-rust-error\r\nContent-Length: 44\r\nConnection: close\r\n\r\n{\"error\":{\"code\":\"temporarily_unavailable\"}}",
            ];
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                loop {
                    let mut chunk = [0_u8; 1024];
                    let size = stream.read(&mut chunk).unwrap();
                    request.extend_from_slice(&chunk[..size]);
                    let text = String::from_utf8_lossy(&request);
                    let Some(header_end) = text.find("\r\n\r\n") else {
                        continue;
                    };
                    let content_length = text[..header_end]
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|value| value.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if request.len() >= header_end + 4 + content_length {
                        break;
                    }
                }
                server_captured
                    .lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&request).to_string());
                stream.write_all(response.as_bytes()).unwrap();
            }
        });

        let requests = Arc::new(AtomicUsize::new(0));
        let retries = Arc::new(AtomicUsize::new(0));
        let request_count = Arc::clone(&requests);
        let retry_count = Arc::clone(&retries);
        let responses = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::clone(&responses);
        let client = Phaseo::new("test")
            .unwrap()
            .with_base_url(format!("http://{address}"))
            .unwrap()
            .with_request_hooks(
                Some(Arc::new(move |_| {
                    request_count.fetch_add(1, Ordering::SeqCst);
                })),
                Some(Arc::new(move |event| {
                    events.lock().unwrap().push(event.clone());
                })),
                Some(Arc::new(move |_| {
                    retry_count.fetch_add(1, Ordering::SeqCst);
                })),
            );
        let read = client
            .request(
                "GET",
                "/safe",
                None,
                &RequestOptions {
                    max_retries: Some(1),
                    ..RequestOptions::default()
                },
            )
            .unwrap();
        assert_eq!(read.request_id.as_deref(), Some("req/rust"));
        assert_eq!(
            read.trace_url.as_deref(),
            Some("https://phaseo.app/settings/usage/logs/requests/req%2Frust")
        );

        let error = client
            .request(
                "POST",
                "/write",
                Some(&serde_json::json!({"model": "test"})),
                &RequestOptions {
                    max_retries: Some(5),
                    idempotency_key: Some("idem-rust".to_string()),
                    ..RequestOptions::default()
                },
            )
            .unwrap_err();
        assert_eq!(error.status, Some(503));
        assert_eq!(error.code.as_deref(), Some("temporarily_unavailable"));
        assert_eq!(error.request_id.as_deref(), Some("req-rust-error"));
        assert_eq!(requests.load(Ordering::SeqCst), 3);
        assert_eq!(retries.load(Ordering::SeqCst), 1);
        let events = responses.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].status, 200);
        assert_eq!(events[0].headers, read.headers);
        assert_eq!(events[1].status, 503);
        assert_eq!(events[1].headers, *error.headers);
        server.join().unwrap();
        assert!(captured.lock().unwrap()[2].contains("Idempotency-Key: idem-rust"));
    }

    fn ok_response() -> String {
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
            .to_string()
    }

    fn counting_provider() -> (Arc<AtomicUsize>, ApiKeyProvider) {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&calls);
        let provider: ApiKeyProvider = Arc::new(move || {
            let call = counter.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(format!("  token-{call}\n"))
        });
        (calls, provider)
    }

    #[test]
    fn api_key_provider_is_called_for_every_request_and_retry() {
        let (base, captured, server) = serve(vec![
            ok_response(),
            ok_response(),
            "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string(),
            ok_response(),
        ]);
        let (calls, provider) = counting_provider();
        let client = Phaseo::from_api_key_provider(provider)
            .with_base_url(base)
            .unwrap();
        client
            .request("GET", "/one", None, &RequestOptions::default())
            .unwrap();
        client.post("/two", &serde_json::json!({})).unwrap();
        client
            .request(
                "GET",
                "/retry",
                None,
                &RequestOptions {
                    max_retries: Some(1),
                    ..RequestOptions::default()
                },
            )
            .unwrap();
        server.join().unwrap();

        let requests = captured.lock().unwrap();
        let tokens: Vec<Vec<String>> = requests
            .iter()
            .map(|request| headers(request, "authorization"))
            .collect();
        assert_eq!(
            tokens,
            vec![
                vec!["Bearer token-1".to_string()],
                vec!["Bearer token-2".to_string()],
                vec!["Bearer token-3".to_string()],
                vec!["Bearer token-4".to_string()],
            ]
        );
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        assert!(!format!("{client:?}").contains("token-"));
    }

    #[test]
    fn request_authorization_header_wins_over_the_provider() {
        let (base, captured, server) = serve(vec![ok_response()]);
        let (calls, provider) = counting_provider();
        let client = Phaseo::from_api_key_provider(provider)
            .with_base_url(base)
            .unwrap();
        client
            .request(
                "GET",
                "/explicit",
                None,
                &RequestOptions {
                    headers: HashMap::from([(
                        "authorization".to_string(),
                        "Bearer explicit".to_string(),
                    )]),
                    ..RequestOptions::default()
                },
            )
            .unwrap();
        server.join().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(
            headers(&captured.lock().unwrap()[0], "authorization"),
            vec!["Bearer explicit".to_string()]
        );
    }

    #[test]
    fn blank_or_failing_credentials_stop_the_request() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());

        let blank = Phaseo::from_api_key_provider(Arc::new(|| Ok(" \t".to_string())))
            .with_base_url(base.clone())
            .unwrap();
        let error = blank.post("/blank", &serde_json::json!({})).unwrap_err();
        assert_eq!(
            error.message,
            "The API key provider returned an empty credential"
        );

        let failing = Phaseo::from_api_key_provider(Arc::new(|| Err("token fetch failed".into())))
            .with_base_url(base.clone())
            .unwrap();
        let error = failing
            .post("/failing", &serde_json::json!({}))
            .unwrap_err();
        assert!(
            error.message.contains("token fetch failed"),
            "{}",
            error.message
        );

        let phaseo_error = Phaseo::from_api_key_provider(Arc::new(|| {
            Err(PhaseoError::configuration("needs id-token: write").into())
        }))
        .with_base_url(base)
        .unwrap();
        let error = phaseo_error
            .post("/typed", &serde_json::json!({}))
            .unwrap_err();
        assert_eq!(error.message, "needs id-token: write");

        assert_eq!(
            listener.accept().map_err(|error| error.kind()).unwrap_err(),
            std::io::ErrorKind::WouldBlock,
            "no request reached the server"
        );
    }

    #[test]
    fn multipart_audio_repeats_non_json_arrays_and_sends_a_named_file() {
        let (base, captured, server) = serve(vec![ok_response()]);
        let client = Phaseo::new("test").unwrap().with_base_url(base).unwrap();
        let file = File::from_bytes(b"RIFF-data", "clip.mp3", None).unwrap();
        let request = serde_json::json!({
            "model": "openai/gpt-4o-transcribe",
            "speaker": ["agent", "customer"],
            "routing": {"only": ["openai"]},
            "language": "en",
            "file": "ignored"
        });
        client.create_transcription(&request, &file).unwrap();
        server.join().unwrap();
        let request = captured.lock().unwrap()[0].clone();
        let content_type = headers(&request, "content-type").remove(0);
        assert!(content_type.starts_with("multipart/form-data; boundary="));
        assert!(request.starts_with("POST /audio/transcriptions HTTP/1.1"));
        assert!(request.contains("name=\"speaker\"\r\n\r\nagent\r\n"));
        assert!(request.contains("name=\"speaker\"\r\n\r\ncustomer\r\n"));
        assert!(request.contains("name=\"routing\"\r\n\r\n{\"only\":[\"openai\"]}\r\n"));
        assert!(request.contains("name=\"language\"\r\n\r\nen\r\n"));
        assert!(!request.contains("name=\"file\"\r\n\r\nignored"));
        assert!(request.contains(
            "name=\"file\"; filename=\"clip.mp3\"\r\nContent-Type: audio/mpeg\r\n\r\nRIFF-data\r\n"
        ));
    }

    #[test]
    fn multipart_file_upload_keeps_purpose_and_query_parameters() {
        let (base, captured, server) = serve(vec![ok_response()]);
        let client = Phaseo::new("test").unwrap().with_base_url(base).unwrap();
        let file = File::from_bytes(b"{\"custom_id\":\"1\"}\n", "input.jsonl", None).unwrap();
        client
            .upload_file(&file, Some("batch"), Some("openai/gpt-4o"), Some("openai"))
            .unwrap();
        server.join().unwrap();
        let request = captured.lock().unwrap()[0].clone();
        assert!(request
            .starts_with("POST /batches/files?model=openai%2Fgpt-4o&provider=openai HTTP/1.1"));
        assert!(request.contains("name=\"purpose\"\r\n\r\nbatch\r\n"));
        assert!(request.contains(
            "name=\"file\"; filename=\"input.jsonl\"\r\nContent-Type: application/jsonl\r\n"
        ));
    }

    #[test]
    fn stream_responses_forces_stream_and_yields_each_sse_payload() {
        let body = "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"Hi\"}\n\ndata: {\"type\":\"response.completed\"}\n\ndata: [DONE]\n\n";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (base, captured, server) = serve(vec![response]);
        let client = Phaseo::new("test").unwrap().with_base_url(base).unwrap();
        let events: Vec<Value> = client
            .stream_responses(&serde_json::json!({"model": "openai/gpt-5.4-nano", "input": "hi"}))
            .unwrap()
            .map(|event| event.unwrap())
            .collect();
        server.join().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["delta"], "Hi");
        assert_eq!(events[1]["type"], "response.completed");
        let request = captured.lock().unwrap()[0].clone();
        assert!(request.starts_with("POST /responses HTTP/1.1"));
        assert!(request.contains("\"stream\":true"));
    }

    #[test]
    fn get_bytes_preserves_binary_payloads() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            while !String::from_utf8_lossy(&request).contains("\r\n\r\n") {
                let mut chunk = [0_u8; 1024];
                let size = stream.read(&mut chunk).unwrap();
                request.extend_from_slice(&chunk[..size]);
            }
            let body = [0_u8, 255, 128, 16];
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: {}\r\nX-Request-Id: req-bin\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(&body).unwrap();
        });
        let client = Phaseo::new("test")
            .unwrap()
            .with_base_url(format!("http://{address}"))
            .unwrap();
        let response = client.get_bytes("/audio/speech").unwrap();
        assert_eq!(response.body, vec![0, 255, 128, 16]);
        assert_eq!(response.request_id.as_deref(), Some("req-bin"));
        assert_eq!(response.headers["content-type"], "audio/mpeg");
        server.join().unwrap();
    }

    #[test]
    fn file_from_bytes_requires_a_filename_and_guesses_audio_types() {
        assert!(File::from_bytes(b"x", "   ", None).is_err());
        assert_eq!(
            File::from_bytes(b"x", "clip.ogg", None)
                .unwrap()
                .content_type,
            "audio/ogg"
        );
        assert_eq!(
            File::from_bytes(b"x", "clip.bin", Some("audio/custom"))
                .unwrap()
                .content_type,
            "audio/custom"
        );
    }
}
