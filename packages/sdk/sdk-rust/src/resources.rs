use serde_json::{json, Value};

use crate::phaseo::{Phaseo, PhaseoError, PhaseoResponse};

fn path_with_query(path: &str, query: &[(&str, &str)]) -> String {
    if query.is_empty() {
        return path.to_string();
    }
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in query {
        if !value.is_empty() {
            serializer.append_pair(name, value);
        }
    }
    let query = serializer.finish();
    if query.is_empty() {
        path.to_string()
    } else {
        format!("{path}?{query}")
    }
}

fn encode_segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

fn get_with_query(
    client: &Phaseo,
    path: &str,
    query: &[(&str, &str)],
) -> Result<PhaseoResponse, PhaseoError> {
    client.get(&path_with_query(path, query))
}

impl Phaseo {
    pub fn generate_speech(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/audio/speech", request)
    }

    pub fn generate_embedding(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/embeddings", request)
    }

    pub fn generate_moderation(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/moderations", request)
    }

    pub fn rerank(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/rerank", request)
    }

    pub fn generate_image(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/images/generations", request)
    }

    pub fn generate_image_edit(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/images/edits", request)
    }

    pub fn generate_message(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/messages", request)
    }

    pub fn create_anthropic_message(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/messages", request)
    }

    pub fn get_models(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/models", query)
    }

    pub fn list_models(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        self.get_models(query)
    }

    /// Looks up the model lifecycle row from `/data/models`. Returns `None` when the
    /// catalogue has no row for `model_id`.
    pub fn get_model_deprecation_info(&self, model_id: &str) -> Result<Option<Value>, PhaseoError> {
        let model_id = model_id.trim();
        if model_id.is_empty() {
            return Ok(None);
        }
        let response = get_with_query(
            self,
            "/data/models",
            &[("model_id", model_id), ("limit", "1")],
        )?;
        let Some(rows) = response.body.get("models").and_then(Value::as_array) else {
            return Ok(None);
        };
        Ok(rows
            .iter()
            .find(|row| {
                row.get("model_id").and_then(Value::as_str) == Some(model_id)
                    || row.get("id").and_then(Value::as_str) == Some(model_id)
            })
            .cloned())
    }

    pub fn validate_model(&self, model_id: &str) -> Result<Value, PhaseoError> {
        let Some(info) = self.get_model_deprecation_info(model_id)? else {
            return Ok(json!({"ok": true, "info": null}));
        };
        let status = info.get("status").and_then(Value::as_str).unwrap_or("");
        let source_status = info
            .get("source_status")
            .and_then(Value::as_str)
            .map(|value| value.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let requestable = status == "active"
            && (source_status.is_empty()
                || source_status == "active"
                || source_status == "available");
        if requestable {
            return Ok(json!({"ok": true, "info": info}));
        }
        let reason = info
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                let replacement = info
                    .get("replacement_model_id")
                    .and_then(Value::as_str)
                    .map(|id| format!(" Use \"{id}\" instead."))
                    .unwrap_or_default();
                if status != "active" {
                    format!(
                        "Model \"{}\" is not active for inference (status: {}).{replacement}",
                        info.get("model_id")
                            .and_then(Value::as_str)
                            .unwrap_or(model_id),
                        if status.is_empty() { "unknown" } else { status }
                    )
                } else {
                    format!(
                        "[phaseo] Model \"{}\" is not active for inference (status: {}).{replacement}",
                        info.get("model_id")
                            .and_then(Value::as_str)
                            .unwrap_or(model_id),
                        source_status
                    )
                }
            });
        Ok(json!({"ok": false, "info": info, "reason": reason}))
    }

    pub fn get_generation(&self, id: &str) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/generations", &[("id", id)])
    }

    pub fn list_providers(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/providers", query)
    }

    pub fn list_endpoints(&self) -> Result<PhaseoResponse, PhaseoError> {
        self.get("/endpoints")
    }

    pub fn list_pricing_models(&self) -> Result<PhaseoResponse, PhaseoError> {
        self.get("/pricing/models")
    }

    pub fn calculate_pricing(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/pricing/calculate", request)
    }

    pub fn get_credits(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/credits", query)
    }

    pub fn get_activity(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/activity", query)
    }

    pub fn get_analytics(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/analytics", query)
    }

    pub fn get_health(&self) -> Result<PhaseoResponse, PhaseoError> {
        self.get("/health")
    }

    pub fn get_async_job_websocket_url(
        &self,
        kind: &str,
        job_id: &str,
        interval_ms: Option<u64>,
        close_on_terminal: Option<bool>,
    ) -> Result<String, PhaseoError> {
        let kind = kind.trim();
        let job_id = job_id.trim();
        if kind.is_empty() {
            return Err(PhaseoError::configuration("kind is required"));
        }
        if job_id.is_empty() {
            return Err(PhaseoError::configuration("job_id is required"));
        }
        let parsed = url::Url::parse(self.base_url())
            .map_err(|_| PhaseoError::configuration("Phaseo base URL must be a valid URL"))?;
        let scheme = if parsed.scheme() == "https" {
            "wss"
        } else {
            "ws"
        };
        let host = parsed.host_str().unwrap_or_default();
        let port = parsed
            .port()
            .map(|port| format!(":{port}"))
            .unwrap_or_default();
        let base_path = parsed.path().trim_end_matches('/');
        let path = format!(
            "{base_path}/async/{}/{}/ws",
            encode_segment(kind),
            encode_segment(job_id)
        );
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        if let Some(interval_ms) = interval_ms {
            query.append_pair("interval_ms", &interval_ms.to_string());
        }
        if let Some(close_on_terminal) = close_on_terminal {
            query.append_pair(
                "close_on_terminal",
                if close_on_terminal { "true" } else { "false" },
            );
        }
        let query = query.finish();
        let suffix = if query.is_empty() {
            String::new()
        } else {
            format!("?{query}")
        };
        Ok(format!("{scheme}://{host}{port}{path}{suffix}"))
    }

    pub fn get_file(&self, file_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/files/{}", encode_segment(file_id)))
    }

    pub fn get_file_content(&self, file_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/files/{}/content", encode_segment(file_id)))
    }

    pub fn list_files(&self) -> Result<PhaseoResponse, PhaseoError> {
        self.get("/files")
    }

    pub fn delete_file(&self, file_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.delete(&format!("/files/{}", encode_segment(file_id)))
    }

    pub fn get_batch_file(&self, file_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/batches/files/{}", encode_segment(file_id)))
    }

    pub fn get_batch_file_content(&self, file_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!(
            "/batches/files/{}/content",
            encode_segment(file_id)
        ))
    }

    pub fn create_batch(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/batches", request)
    }

    pub fn get_batch(&self, batch_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/batches/{}", encode_segment(batch_id)))
    }

    pub fn retrieve_batch(&self, batch_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get_batch(batch_id)
    }

    pub fn cancel_batch(&self, batch_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.request(
            "POST",
            &format!("/batches/{}/cancel", encode_segment(batch_id)),
            None,
            &crate::RequestOptions::default(),
        )
    }

    pub fn list_batches(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/batches", query)
    }

    pub fn get_batch_results(&self, batch_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/batches/{}/results", encode_segment(batch_id)))
    }

    pub fn create_video(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/videos", request)
    }

    pub fn generate_video(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.create_video(request)
    }

    pub fn get_video(&self, video_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/videos/{}", encode_segment(video_id)))
    }

    pub fn list_videos(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/videos", query)
    }

    pub fn cancel_video(&self, video_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.request(
            "POST",
            &format!("/videos/{}/cancel", encode_segment(video_id)),
            None,
            &crate::RequestOptions::default(),
        )
    }

    pub fn delete_video(&self, video_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.delete(&format!("/videos/{}", encode_segment(video_id)))
    }

    pub fn get_video_content(&self, video_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/videos/{}/content", encode_segment(video_id)))
    }

    pub fn create_video_download_url(&self, video_id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.request(
            "POST",
            &format!("/videos/{}/download_url", encode_segment(video_id)),
            None,
            &crate::RequestOptions::default(),
        )
    }

    pub fn list_api_keys(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/keys", query)
    }

    pub fn create_api_key(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/keys", request)
    }

    pub fn get_api_key(&self, id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/keys/{}", encode_segment(id)))
    }

    pub fn update_api_key(&self, id: &str, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.patch(&format!("/keys/{}", encode_segment(id)), request)
    }

    pub fn delete_api_key(&self, id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.delete(&format!("/keys/{}", encode_segment(id)))
    }

    pub fn get_current_api_key(&self) -> Result<PhaseoResponse, PhaseoError> {
        self.get("/key")
    }

    pub fn list_workspaces(&self, query: &[(&str, &str)]) -> Result<PhaseoResponse, PhaseoError> {
        get_with_query(self, "/workspaces", query)
    }

    pub fn create_workspace(&self, request: &Value) -> Result<PhaseoResponse, PhaseoError> {
        self.post("/workspaces", request)
    }

    pub fn get_workspace(&self, id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.get(&format!("/workspaces/{}", encode_segment(id)))
    }

    pub fn update_workspace(
        &self,
        id: &str,
        request: &Value,
    ) -> Result<PhaseoResponse, PhaseoError> {
        self.patch(&format!("/workspaces/{}", encode_segment(id)), request)
    }

    pub fn delete_workspace(&self, id: &str) -> Result<PhaseoResponse, PhaseoError> {
        self.delete(&format!("/workspaces/{}", encode_segment(id)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{headers, serve};

    fn ok_response() -> String {
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
            .to_string()
    }

    #[test]
    fn websocket_url_uses_the_matching_scheme_and_options() {
        let client = Phaseo::new("test").unwrap();
        let url = client
            .get_async_job_websocket_url("batch", "batch/1", Some(250), Some(true))
            .unwrap();
        assert_eq!(
            url,
            "wss://api.phaseo.app/v1/async/batch/batch%2F1/ws?interval_ms=250&close_on_terminal=true"
        );
        let local = Phaseo::new("test")
            .unwrap()
            .with_base_url("http://localhost:8787/v1")
            .unwrap();
        assert_eq!(
            local
                .get_async_job_websocket_url("video", "vid", None, None)
                .unwrap(),
            "ws://localhost:8787/v1/async/video/vid/ws"
        );
        assert!(client
            .get_async_job_websocket_url("batch", "  ", None, None)
            .is_err());
    }

    #[test]
    fn model_lifecycle_lookup_uses_the_catalogue_endpoint_and_reports_inactive_models() {
        let active_body = r#"{"models":[{"model_id":"openai/gpt-5.4","status":"active","source_status":"available"}]}"#;
        let retired_body = r#"{"models":[{"model_id":"openai/old","status":"retired","replacement_model_id":"openai/new"}]}"#;
        let active = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{active_body}",
            active_body.len()
        );
        let retired = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{retired_body}",
            retired_body.len()
        );
        let (base, captured, server) = serve(vec![active, retired]);
        let client = Phaseo::new("test").unwrap().with_base_url(base).unwrap();
        assert_eq!(client.validate_model("openai/gpt-5.4").unwrap()["ok"], true);
        let retired = client.validate_model("openai/old").unwrap();
        assert_eq!(retired["ok"], false);
        assert!(retired["reason"].as_str().unwrap().contains("openai/new"));
        server.join().unwrap();
        let requests = captured.lock().unwrap().clone();
        assert!(
            requests[0].starts_with("GET /data/models?model_id=openai%2Fgpt-5.4&limit=1 HTTP/1.1")
        );
    }

    #[test]
    fn resource_wrappers_encode_ids_and_keep_query_parameters() {
        let (base, captured, server) = serve(vec![ok_response(), ok_response(), ok_response()]);
        let client = Phaseo::new("test").unwrap().with_base_url(base).unwrap();
        client
            .list_models(&[("limit", "5"), ("include", "pricing")])
            .unwrap();
        client.get_generation("gen/1").unwrap();
        client.cancel_batch("batch/1").unwrap();
        server.join().unwrap();
        let requests = captured.lock().unwrap().clone();
        assert!(requests[0].starts_with("GET /models?limit=5&include=pricing HTTP/1.1"));
        assert!(requests[1].starts_with("GET /generations?id=gen%2F1 HTTP/1.1"));
        assert!(requests[2].starts_with("POST /batches/batch%2F1/cancel HTTP/1.1"));
        assert_eq!(
            headers(&requests[2], "content-length"),
            Vec::<String>::new()
        );
    }
}
