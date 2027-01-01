use std::io::{BufRead, BufReader, Read};

use serde_json::Value;

use crate::PhaseoError;

/// A server-sent-events stream from a Phaseo streaming endpoint.
///
/// Each item is one parsed JSON `data:` payload. The stream ends at `data: [DONE]`
/// or when the server closes the response.
pub struct EventStream {
    reader: BufReader<Box<dyn Read + Send + Sync>>,
    data_lines: Vec<String>,
    done: bool,
}

impl EventStream {
    pub(crate) fn new(reader: Box<dyn Read + Send + Sync>) -> Self {
        Self {
            reader: BufReader::new(reader),
            data_lines: Vec::new(),
            done: false,
        }
    }

    fn next_event(&mut self) -> Result<Option<Value>, PhaseoError> {
        let mut line = String::new();
        loop {
            line.clear();
            let read = self
                .reader
                .read_line(&mut line)
                .map_err(|error| PhaseoError {
                    message: format!("Phaseo stream error: {error}"),
                    status: None,
                    headers: Box::default(),
                    body: None,
                    code: None,
                    request_id: None,
                    trace_url: None,
                    retry_after: None,
                })?;
            if read == 0 {
                if self.data_lines.is_empty() {
                    return Ok(None);
                }
                return self.flush_event();
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                if let Some(value) = self.flush_event()? {
                    return Ok(Some(value));
                }
                continue;
            }
            if let Some(data) = trimmed.strip_prefix("data:") {
                let data = data.strip_prefix(' ').unwrap_or(data);
                if data.trim() == "[DONE]" {
                    self.done = true;
                    return Ok(None);
                }
                self.data_lines.push(data.to_string());
            }
        }
    }

    fn flush_event(&mut self) -> Result<Option<Value>, PhaseoError> {
        if self.data_lines.is_empty() {
            return Ok(None);
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        let value = serde_json::from_str(&data).map_err(|error| PhaseoError {
            message: format!("Phaseo stream returned invalid JSON: {error}"),
            status: None,
            headers: Box::default(),
            body: None,
            code: None,
            request_id: None,
            trace_url: None,
            retry_after: None,
        })?;
        Ok(Some(value))
    }
}

impl Iterator for EventStream {
    type Item = Result<Value, PhaseoError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        match self.next_event() {
            Ok(Some(value)) => Some(Ok(value)),
            Ok(None) => {
                self.done = true;
                None
            }
            Err(error) => {
                self.done = true;
                Some(Err(error))
            }
        }
    }
}
