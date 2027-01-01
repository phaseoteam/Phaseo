use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

use crate::PhaseoError;

static BOUNDARY_COUNTER: AtomicU64 = AtomicU64::new(0);

const JSON_FORM_FIELDS: &[&str] = &[
    "provider",
    "config",
    "debug",
    "include",
    "timestamp_granularities",
    "chunking_strategy",
    "languages",
    "keywords",
    "context_bias",
    "input_reference",
    "models",
    "routing",
    "beta",
];

const CONTENT_TYPES: &[(&str, &str)] = &[
    ("flac", "audio/flac"),
    ("mp3", "audio/mpeg"),
    ("mp4", "audio/mp4"),
    ("mpeg", "audio/mpeg"),
    ("mpga", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("ogg", "audio/ogg"),
    ("wav", "audio/wav"),
    ("webm", "audio/webm"),
    ("jsonl", "application/jsonl"),
    ("json", "application/json"),
];

/// A named file sent as a multipart/form-data part.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct File {
    pub filename: String,
    pub content_type: String,
    pub data: Vec<u8>,
}

impl File {
    /// Builds a file from bytes. The filename is required because the gateway reads
    /// the audio format from its extension.
    pub fn from_bytes(
        data: impl Into<Vec<u8>>,
        filename: impl Into<String>,
        content_type: Option<&str>,
    ) -> Result<Self, PhaseoError> {
        let filename = filename.into();
        if filename.trim().is_empty() {
            return Err(PhaseoError::configuration(
                "file has no filename: pass a filename such as \"clip.mp3\"; the gateway reads the audio format from its extension",
            ));
        }
        let content_type = content_type
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| content_type_for(&filename));
        Ok(Self {
            filename,
            content_type,
            data: data.into(),
        })
    }

    /// Reads a file from disk, named by its basename.
    pub fn from_path(path: impl AsRef<Path>) -> Result<Self, PhaseoError> {
        let path = path.as_ref();
        let filename = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(|| {
                PhaseoError::configuration(
                    "file has no filename: use a path with a file name, such as \"clip.mp3\"",
                )
            })?;
        let data = std::fs::read(path).map_err(|error| {
            PhaseoError::configuration(format!("unable to read file {}: {error}", path.display()))
        })?;
        Self::from_bytes(data, filename, None)
    }
}

pub(crate) fn content_type_for(filename: &str) -> String {
    let extension = filename
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase());
    extension
        .and_then(|extension| {
            CONTENT_TYPES
                .iter()
                .find(|(name, _)| *name == extension)
                .map(|(_, content_type)| (*content_type).to_string())
        })
        .unwrap_or_else(|| "application/octet-stream".to_string())
}

pub(crate) fn encode_multipart(
    fields: &Value,
    file_field: &str,
    file: &File,
) -> Result<(String, Vec<u8>), PhaseoError> {
    let object = fields
        .as_object()
        .ok_or_else(|| PhaseoError::configuration("multipart fields must be a JSON object"))?;
    let boundary = next_boundary();
    let mut body = Vec::new();
    write_fields(&mut body, &boundary, object, file_field, file);
    write_file(&mut body, &boundary, file_field, file);
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok((format!("multipart/form-data; boundary={boundary}"), body))
}

fn next_boundary() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let counter = BOUNDARY_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("----PhaseoBoundary{nanos:x}{counter:x}")
}

fn write_fields(
    body: &mut Vec<u8>,
    boundary: &str,
    object: &Map<String, Value>,
    file_field: &str,
    _file: &File,
) {
    for (name, value) in object {
        if name == file_field || name == "filename" || name == "content_type" {
            continue;
        }
        if value.is_null() {
            continue;
        }
        if let Some(items) = value.as_array() {
            if !JSON_FORM_FIELDS.contains(&name.as_str()) {
                for item in items {
                    if item.is_null() {
                        continue;
                    }
                    write_field(body, boundary, name, &form_value(item));
                }
                continue;
            }
        }
        write_field(body, boundary, name, &form_value(value));
    }
}

fn form_value(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn write_field(body: &mut Vec<u8>, boundary: &str, name: &str, value: &str) {
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n",
            escape(name)
        )
        .as_bytes(),
    );
    body.extend_from_slice(value.as_bytes());
    body.extend_from_slice(b"\r\n");
}

fn write_file(body: &mut Vec<u8>, boundary: &str, field: &str, file: &File) {
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            escape(field),
            escape(&file.filename),
            file.content_type
        )
        .as_bytes(),
    );
    body.extend_from_slice(&file.data);
    body.extend_from_slice(b"\r\n");
}

fn escape(value: &str) -> String {
    value
        .replace('"', "%22")
        .replace('\r', "%0D")
        .replace('\n', "%0A")
}
