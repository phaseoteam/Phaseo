use std::io::{BufRead, BufReader, Read};

use serde_json::Value;

use crate::PhaseoError;

const MAX_LINE_BYTES: usize = 1_048_576;
const MAX_EVENT_BYTES: usize = 8 * 1_048_576;

/// A server-sent-events stream from a Phaseo streaming endpoint.
///
/// Each item is one parsed JSON `data:` payload. The stream ends at `data: [DONE]`
/// or when the server closes the response.
pub struct EventStream {
    reader: BufReader<Box<dyn Read + Send + Sync>>,
    data_lines: Vec<String>,
    data_bytes: usize,
    done: bool,
    first_line: bool,
    request_id: Option<String>,
}

impl EventStream {
    pub(crate) fn new(reader: Box<dyn Read + Send + Sync>, request_id: Option<String>) -> Self {
        Self {
            reader: BufReader::new(reader),
            data_lines: Vec::new(),
            data_bytes: 0,
            done: false,
            first_line: true,
            request_id,
        }
    }

    /// The gateway request ID from the streaming response headers, if present.
    pub fn request_id(&self) -> Option<&str> {
        self.request_id.as_deref()
    }

    fn next_event(&mut self) -> Result<Option<Value>, PhaseoError> {
        loop {
            let Some(line) = self.read_line()? else {
                if self.data_lines.is_empty() {
                    return Ok(None);
                }
                return self.flush_event();
            };
            if line.is_empty() {
                if let Some(value) = self.flush_event()? {
                    return Ok(Some(value));
                }
                continue;
            }
            if let Some(data) = line.strip_prefix("data:") {
                let data = data.strip_prefix(' ').unwrap_or(data);
                if data.trim() == "[DONE]" {
                    self.done = true;
                    return Ok(None);
                }
                self.data_bytes = self.data_bytes.saturating_add(data.len() + 1);
                if self.data_bytes > MAX_EVENT_BYTES {
                    return Err(stream_error(format!(
                        "Phaseo stream event exceeds {MAX_EVENT_BYTES} bytes"
                    )));
                }
                self.data_lines.push(data.to_string());
            }
        }
    }

    fn read_line(&mut self) -> Result<Option<String>, PhaseoError> {
        let mut bytes = Vec::new();
        loop {
            let buffer = self
                .reader
                .fill_buf()
                .map_err(|error| stream_error(format!("Phaseo stream error: {error}")))?;
            if buffer.is_empty() {
                if bytes.is_empty() {
                    return Ok(None);
                }
                break;
            }
            if let Some(index) = buffer
                .iter()
                .position(|byte| *byte == b'\n' || *byte == b'\r')
            {
                bytes.extend_from_slice(&buffer[..index]);
                let delimiter = buffer[index];
                self.reader.consume(index + 1);
                if delimiter == b'\r' {
                    let next_is_line_feed = {
                        let next = self.reader.fill_buf().map_err(|error| {
                            stream_error(format!("Phaseo stream error: {error}"))
                        })?;
                        next.first() == Some(&b'\n')
                    };
                    if next_is_line_feed {
                        self.reader.consume(1);
                    }
                }
                break;
            }
            bytes.extend_from_slice(buffer);
            let length = buffer.len();
            self.reader.consume(length);
            if bytes.len() > MAX_LINE_BYTES {
                return Err(stream_error(format!(
                    "Phaseo stream line exceeds {MAX_LINE_BYTES} bytes"
                )));
            }
        }
        if bytes.len() > MAX_LINE_BYTES {
            return Err(stream_error(format!(
                "Phaseo stream line exceeds {MAX_LINE_BYTES} bytes"
            )));
        }
        if self.first_line {
            self.first_line = false;
            if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
                bytes.drain(..3);
            }
        }
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|error| stream_error(format!("Phaseo stream returned invalid UTF-8: {error}")))
    }

    fn flush_event(&mut self) -> Result<Option<Value>, PhaseoError> {
        if self.data_lines.is_empty() {
            return Ok(None);
        }
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        self.data_bytes = 0;
        let value = serde_json::from_str(&data).map_err(|error| {
            stream_error(format!("Phaseo stream returned invalid JSON: {error}"))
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

fn stream_error(message: String) -> PhaseoError {
    PhaseoError {
        message,
        status: None,
        headers: Box::default(),
        body: None,
        code: None,
        request_id: None,
        trace_url: None,
        retry_after: None,
    }
}
