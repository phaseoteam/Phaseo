from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterator, Literal, Optional, TypeAlias, Union, overload
from typing_extensions import NotRequired, TypedDict, Unpack

import httpx
import json
import os
import time
import warnings
from urllib.parse import quote, urlencode, urlparse, urlunparse

from gen.client import Client
from gen import models
from gen import operations as ops
from phaseo_devtools import TelemetryRecorder, create_phaseo_devtools
from ._version import __version__
from .model_ids import MODEL_IDS, ModelIds
from .auth import ApiKeyProvider
from .workload_tokens import github_actions_token, vercel_token
from .transport import HttpClient, APIResponse, PhaseoHTTPError, RawResponse, RequestHook, request_trace_url
from .helpers import parse_output, output_text, collect_stream, check_capabilities, check_parameter_support, batch_results, match_batch_result, StructuredOutputError, StreamResponseError
from .async_client import AsyncPhaseo, AsyncJobHandle, collect_async_stream, ParsedOutput
from .realtime import AsyncRealtime, RealtimeSession, RealtimeSessionClosedError, realtime_final_bill
from .media import upload_input, form_fields, download_to
from .jobs import (
    JobWaitOptions, JobTimeoutError, JobCancelledError, JobFailedError, JobHandle,
    wait_for_job, create_and_wait_for_job,
)
from .pagination import iter_items, iter_pages
from .webhooks import compute_async_webhook_signature, verify_async_webhook_signature

DEFAULT_BASE_URL = "https://api.phaseo.app/v1"
REGIONAL_BASE_URLS = {
    "global": DEFAULT_BASE_URL,
    "eu": "https://eu.api.phaseo.app/v1",
    "us": "https://us.api.phaseo.app/v1",
}
DEFAULT_USER_AGENT = f"phaseo-python/{__version__}"
PREFLIGHT_STRUCTURAL_FIELDS = {
    "model", "input", "messages", "prompt", "contents", "provider", "providers", "routing",
    "metadata", "session_id", "app", "webhook", "idempotency_key",
}


class _ChatCompletionsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.ChatCompletionsRequest | ChatCompletionsParams):
        payload = dict(params)
        if payload.get("stream"):
            return self._parent.stream_chat(payload)
        return self._parent.generate_text(payload)


class _ChatResource:
    def __init__(self, parent: "Phaseo"):
        self.completions = _ChatCompletionsResource(parent)


class _ResponsesResource:
    def parse(self, params: models.ResponsesRequest, schema: type[ParsedOutput]) -> ParsedOutput:
        if params.get("stream"):
            raise ValueError("parse requires a completed response")
        return parse_output(self._parent.generate_response(params), schema)
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.ResponsesRequest):
        payload = dict(params)
        if payload.get("stream"):
            return self._parent.stream_responses(payload)
        return self._parent.generate_response(payload)


class _MessagesResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.AnthropicMessagesRequest) -> dict[str, Any] | Iterator["MessageStreamChunk"]:
        payload = dict(params)
        if payload.get("stream"):
            return self._parent.stream_message(payload)
        return self._parent.generate_message(payload)


class _ImagesResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def generate(self, params: models.ImagesGenerationRequest) -> dict[str, Any]:
        return self._parent.generate_image(params)


class _AudioSpeechResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.AudioSpeechRequest) -> bytes:
        return self._parent.generate_speech(params)


class _AudioTranscriptionsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.AudioTranscriptionRequest | dict[str, Any]) -> dict[str, Any]:
        return self._parent.generate_transcription(dict(params))


class _AudioTranslationsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.AudioTranslationRequest | dict[str, Any]) -> dict[str, Any]:
        return self._parent.generate_translation(dict(params))


class _AudioResource:
    def __init__(self, parent: "Phaseo"):
        self.speech = _AudioSpeechResource(parent)
        self.transcriptions = _AudioTranscriptionsResource(parent)
        self.translations = _AudioTranslationsResource(parent)


class _ModerationsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.ModerationsRequest) -> dict[str, Any]:
        return self._parent.generate_moderation(params)


class _ExtractionsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.ExtractionRequest) -> models.ExtractionResponse:
        return self._parent.create_extraction(params)


class _DecisionsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.OpenAIDecisionsRequest) -> models.OpenAIDecisionsResponse:
        return self._parent.make_decision(params)

    @overload
    def make(self, params: models.DecisionsRequest) -> models.DecisionsResponse: ...

    @overload
    def make(self, params: models.OpenAIDecisionsRequest) -> models.OpenAIDecisionsResponse: ...

    def make(self, params: models.DecisionCreateRequest) -> models.DecisionCreateResponse:
        return self._parent.make_decision(params)


class _BatchesResource:
    def start(self, params: dict[str, Any]) -> JobHandle:
        job = self.create(params)
        return JobHandle("batch", job["id"], self.retrieve, job, self.cancel)

    def resume(self, job_id: str) -> JobHandle:
        return JobHandle("batch", job_id, self.retrieve, cancel=self.cancel)

    def results(self, job_id: str):
        return batch_results(self.stream_results(job_id))
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.BatchRequest | dict[str, Any]) -> dict[str, Any]:
        return self._parent.create_batch(params)

    def create_and_wait(self, params: models.BatchRequest | dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.create_batch_and_wait(params, **options)

    def wait(self, batch_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.wait_for_batch(batch_id, **options)

    def list(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._parent.list_batches(params)

    def pages(self, params: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
        options = dict(params or {})
        limit, offset = int(options.pop("limit", 50)), int(options.pop("offset", 0))
        return iter_pages(lambda page: self.list({**options, **page}), limit=limit, offset=offset)

    def all(self, params: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
        options = dict(params or {})
        limit, offset = int(options.pop("limit", 50)), int(options.pop("offset", 0))
        return iter_items(lambda page: self.list({**options, **page}), limit=limit, offset=offset)

    def list_models(self) -> dict[str, Any]:
        return self._parent.list_batch_models()

    def retrieve(self, batch_id: str) -> dict[str, Any]:
        return self._parent.get_batch(batch_id)

    def stream_results(self, batch_id: str) -> Iterator[bytes]:
        return self._parent.stream_batch_results(batch_id)

    def cancel(self, batch_id: str) -> dict[str, Any]:
        return self._parent.cancel_batch(batch_id)

    def websocket_url(
        self,
        batch_id: str,
        *,
        interval_ms: Optional[int] = None,
        close_on_terminal: Optional[bool] = None,
    ) -> str:
        return self._parent.get_async_job_websocket_url(
            "batch",
            batch_id,
            interval_ms=interval_ms,
            close_on_terminal=close_on_terminal,
        )


class _FilesResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._parent.upload_file(**params)

    def list(self) -> dict[str, Any]:
        return self._parent.list_files()

    def retrieve(self, file_id: str) -> dict[str, Any]:
        return self._parent.get_file(file_id)

    def content(self, file_id: str) -> bytes:
        return self._parent.get_file_content(file_id)


class _ModelsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def list(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._parent.get_models(params)

    def capabilities(self, model_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._parent.get_model_endpoint_capabilities(model_id, params)

    def check_parameters(
        self,
        model_id: str,
        parameter_values: dict[str, Any],
        *,
        endpoint: str | None = None,
        provider: str | list[str] | None = None,
    ) -> dict[str, Any]:
        return self._parent.check_model_parameters(
            model_id,
            parameter_values,
            endpoint=endpoint,
            provider=provider,
        )

    def preflight(
        self,
        request: dict[str, Any],
        *,
        endpoint: str | None = None,
        provider: str | list[str] | None = None,
    ) -> dict[str, Any]:
        return self._parent.preflight_request(request, endpoint=endpoint, provider=provider)

    def get_deprecation_info(self, model_id: str) -> Optional[ModelLifecycleInfo]:
        return self._parent.get_model_deprecation_info(model_id)

    def validate(self, model_id: str) -> dict[str, Any]:
        return self._parent.validate_model(model_id)


class _VideosResource:
    def start(self, params: dict[str, Any]) -> JobHandle:
        job = self.create(params)
        return JobHandle("video", job["id"], self.retrieve, job, self.cancel)

    def resume(self, job_id: str) -> JobHandle:
        return JobHandle("video", job_id, self.retrieve, cancel=self.cancel)

    def stream_content(self, job_id: str) -> Iterator[bytes]:
        return self._parent.stream_content(f"/videos/{quote(job_id, safe='')}/content")
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._parent.generate_video(params)

    def generate_and_wait(self, params: dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.generate_video_and_wait(params, **options)

    def wait(self, video_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.wait_for_video(video_id, **options)

    def list(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._parent.list_videos(params)

    def pages(self, params: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
        options = dict(params or {})
        limit, offset = int(options.pop("limit", 50)), int(options.pop("offset", 0))
        return iter_pages(lambda page: self.list({**options, **page}), limit=limit, offset=offset)

    def all(self, params: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
        options = dict(params or {})
        limit, offset = int(options.pop("limit", 50)), int(options.pop("offset", 0))
        return iter_items(lambda page: self.list({**options, **page}), limit=limit, offset=offset)

    def retrieve(self, video_id: str) -> dict[str, Any]:
        return self._parent.get_video(video_id)

    def content(self, video_id: str) -> bytes:
        return self._parent.get_video_content(video_id)

    def download_url(self, video_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._parent.get_video_download_url(video_id, params)

    def cancel(self, video_id: str) -> dict[str, Any]:
        return self._parent.cancel_video(video_id)

    def delete(self, video_id: str) -> dict[str, Any]:
        return self._parent.delete_video(video_id)

    def list_models(self) -> dict[str, Any]:
        return self._parent.list_video_models()

    def websocket_url(
        self,
        video_id: str,
        *,
        interval_ms: Optional[int] = None,
        close_on_terminal: Optional[bool] = None,
    ) -> str:
        return self._parent.get_async_job_websocket_url(
            "video",
            video_id,
            interval_ms=interval_ms,
            close_on_terminal=close_on_terminal,
        )


class _AsyncJobsResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def websocket_url(
        self,
        kind: Literal["batch", "video"],
        job_id: str,
        *,
        interval_ms: Optional[int] = None,
        close_on_terminal: Optional[bool] = None,
    ) -> str:
        return self._parent.get_async_job_websocket_url(
            kind,
            job_id,
            interval_ms=interval_ms,
            close_on_terminal=close_on_terminal,
        )


KnownModelId: TypeAlias = models.KnownModelId
ModelId: TypeAlias = Union[KnownModelId, str]
PhaseoLogLevel: TypeAlias = Literal["info", "warn", "error"]
PhaseoLogger: TypeAlias = Callable[[PhaseoLogLevel, str, dict[str, Any]], None]


class ModelLifecycleInfo(TypedDict):
    model_id: str
    status: Literal["active", "deprecated", "retired"]
    source_status: Optional[str]
    deprecation_date: Optional[str]
    retirement_date: Optional[str]
    replacement_model_id: Optional[str]
    message: Optional[str]


class ChatCompletionsParams(TypedDict, total=False):
    model: ModelId
    messages: list[models.ChatMessage]
    reasoning: NotRequired[list[dict[str, Any]]]
    frequency_penalty: NotRequired[Union[float, int]]
    logit_bias: NotRequired[Dict[str, Union[float, int]]]
    max_output_tokens: NotRequired[int]
    max_completions_tokens: NotRequired[int]
    meta: NotRequired[bool]
    presence_penalty: NotRequired[Union[float, int]]
    seed: NotRequired[int]
    stream: NotRequired[bool]
    temperature: NotRequired[Union[float, int]]
    tools: NotRequired[list[dict[str, Any]]]
    max_tool_calls: NotRequired[int]
    parallel_tool_calls: NotRequired[bool]
    tool_choice: NotRequired[Any]
    top_k: NotRequired[int]
    logprobs: NotRequired[bool]
    top_logprobs: NotRequired[int]
    top_p: NotRequired[Union[float, int]]
    usage: NotRequired[bool]


class ChatStreamChunk(TypedDict, total=False):
    text: str
    usage: Optional[dict[str, Any]]
    reasoning_tokens: Optional[int]
    raw: NotRequired[Any]


class ResponseStreamChunk(TypedDict, total=False):
    # Text added by this event. Empty on `.done` and `response.completed` events, which repeat streamed text.
    text: str
    # Full text carried by a `.done` event such as `response.output_text.done`.
    full_text: NotRequired[str]
    usage: Optional[dict[str, Any]]
    reasoning_tokens: Optional[int]
    raw: NotRequired[Any]


class MessageStreamChunk(TypedDict, total=False):
    text: str
    usage: Optional[dict[str, Any]]
    reasoning_tokens: Optional[int]
    raw: NotRequired[Any]


class VideoInputReference(TypedDict, total=False):
    type: Literal["image", "video", "mask"]
    role: Literal["first_frame", "last_frame", "reference", "source", "mask"]
    reference_type: str
    url: str
    data: str
    mime_type: str
    asset_id: str


class VideoCreateRequest(TypedDict, total=False):
    model: ModelId
    prompt: str
    duration_seconds: int
    size: str
    resolution: str
    aspect_ratio: str
    seed: int
    sample_count: int
    negative_prompt: str
    generate_audio: bool
    enhance_prompt: bool
    compression_quality: int | Literal["optimized", "lossless"]
    person_generation: str
    resize_mode: str
    input_references: list[VideoInputReference]
    provider_params: dict[str, Any]
    output: dict[str, Any]
    webhook: dict[str, Any]
    provider: dict[str, Any]
    debug: dict[str, Any]
    beta: dict[str, Any]


class _ThreeDResource:
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.ThreeDGenerationRequest | dict[str, Any]) -> models.ThreeDJob:
        return self._parent.generate_three_d(params)

    def retrieve(self, job_id: str) -> models.ThreeDJob:
        return self._parent.get_three_d_job(job_id)

    def content(self, job_id: str) -> models.ThreeDContent:
        return self._parent.get_three_d_content(job_id)

    def start(self, params: dict[str, Any]) -> JobHandle:
        job = self.create(params)
        return JobHandle("3d", job["id"], self.retrieve, job)

    def resume(self, job_id: str) -> JobHandle:
        return JobHandle("3d", job_id, self.retrieve)

    def wait(self, job_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return wait_for_job("3d", job_id, self.retrieve, **options)

    def generate_and_wait(self, params: dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return create_and_wait_for_job("3d", lambda: self.create(params), self.retrieve, **options)


class _MusicResource:
    def start(self, params: dict[str, Any]) -> JobHandle:
        job = self.create(params)
        return JobHandle("music", job["id"], self.retrieve, job)

    def resume(self, job_id: str) -> JobHandle:
        return JobHandle("music", job_id, self.retrieve)
    def __init__(self, parent: "Phaseo"):
        self._parent = parent

    def create(self, params: models.MusicGenerateRequest | dict[str, Any]) -> dict[str, Any]:
        return self._parent.generate_music(params)

    def retrieve(self, music_id: str) -> dict[str, Any]:
        return self._parent.get_music_generation(music_id)

    def generate_and_wait(self, params: models.MusicGenerateRequest | dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.generate_music_and_wait(params, **options)

    def wait(self, music_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return self._parent.wait_for_music(music_id, **options)


class _JsonResource:
    def __init__(self, parent: "Phaseo", path: str):
        self._parent, self._path = parent, path

    def create(self, params: dict[str, Any]) -> APIResponse:
        return self._parent.request("POST", self._path, body=params)


class Phaseo:
    def __init__(
        self,
        api_key: Optional[Union[str, ApiKeyProvider]] = None,
        base_url: Optional[str] = None,
        timeout: Optional[float] = None,
        devtools: Optional[dict[str, Any]] = None,
        enable_deprecation_warnings: bool = True,
        warnings_as_errors: bool = False,
        logger: Optional[PhaseoLogger] = None,
        app: Optional[dict[str, str]] = None,
        client_source: Optional[str] = None,
        client_source_version: Optional[str] = None,
        region: Optional[Literal["global", "eu", "us"]] = None,
        max_retries: int = 0,
        http_client: httpx.Client | None = None,
        on_request: RequestHook | None = None,
        on_response: RequestHook | None = None,
        on_retry: RequestHook | None = None,
    ):
        api_key = api_key or os.getenv("PHASEO_API_KEY")
        if not api_key:
            raise ValueError("api_key is required (pass api_key or set PHASEO_API_KEY)")
        # A credential function sets Authorization on every request instead of once here.
        self._api_key = api_key
        provider = api_key if callable(api_key) else None

        if base_url is not None and region is not None:
            raise ValueError("base_url and region cannot be used together")
        if region is not None and region not in REGIONAL_BASE_URLS:
            raise ValueError("region must be one of: global, eu, us")
        host = (base_url or REGIONAL_BASE_URLS[region or "global"]).rstrip("/")
        self._base_url = host
        self._headers = {
            **({} if provider else {"Authorization": f"Bearer {api_key}"}),
            "User-Agent": DEFAULT_USER_AGENT,
            "X-Phaseo-Client": client_source or "phaseo-python",
            "X-Phaseo-Client-Version": client_source_version or __version__,
        }
        if app:
            app_headers = {
                "X-App-Id": app.get("id"),
                "X-App-Name": app.get("name"),
                "HTTP-Referer": app.get("url"),
            }
            self._headers.update({
                key: value.strip()
                for key, value in app_headers.items()
                if isinstance(value, str) and value.strip()
            })
        self._client = HttpClient(base_url=host, headers=self._headers, timeout=timeout, max_retries=max_retries, http_client=http_client,
                                  on_request=on_request, on_response=on_response, on_retry=on_retry, api_key_provider=provider)
        self._timeout = timeout
        self.chat = _ChatResource(self)
        self.responses = _ResponsesResource(self)
        self.messages = _MessagesResource(self)
        self.images = _ImagesResource(self)
        self.audio = _AudioResource(self)
        self.moderations = _ModerationsResource(self)
        self.decisions = _DecisionsResource(self)
        self.extractions = _ExtractionsResource(self)
        self.batches = _BatchesResource(self)
        self.files = _FilesResource(self)
        self.models = _ModelsResource(self)
        self.videos = _VideosResource(self)
        self.three_d = _ThreeDResource(self)
        self.music = _MusicResource(self)
        self.ocr = _JsonResource(self, "/ocr")
        self.rerank = _JsonResource(self, "/rerank")
        self.parse = _JsonResource(self, "/parse")
        self.embeddings = _JsonResource(self, "/embeddings")
        self.async_jobs = _AsyncJobsResource(self)
        self._coming_soon_message = "This endpoint is not yet supported in the SDK."
        self._devtools = TelemetryRecorder(devtools)
        self._enable_deprecation_warnings = enable_deprecation_warnings
        self._warnings_as_errors = warnings_as_errors
        self._logger = logger
        self._warned_models: set[str] = set()
        self._model_lifecycle_cache: dict[str, Optional[ModelLifecycleInfo]] = {}

    @property
    def raw_client(self) -> Client:
        return self._client

    def close(self) -> None:
        self._client.close()

    def stream_content(self, path: str) -> Iterator[bytes]:
        if not path.startswith("/") or path.startswith("//"):
            raise ValueError("Expected a relative API path")
        with self._client.stream("GET", self._base_url + path) as response:
            yield from response.iter_bytes()

    def __enter__(self) -> "Phaseo":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def with_options(self, *, timeout: float | None = None, max_retries: int | None = None, headers: dict[str, str] | None = None) -> "Phaseo":
        scoped = Phaseo(api_key=self._api_key, base_url=self._base_url,
            timeout=self._timeout if timeout is None else timeout,
            max_retries=self._client.max_retries if max_retries is None else max_retries,
            http_client=self._client.http, enable_deprecation_warnings=self._enable_deprecation_warnings,
            warnings_as_errors=self._warnings_as_errors, logger=self._logger,
            on_request=self._client.on_request, on_response=self._client.on_response, on_retry=self._client.on_retry)
        scoped._headers.update(self._headers)
        scoped._headers.update(headers or {})
        scoped._devtools = self._devtools
        return scoped

    def check_model_capabilities(self, model_id: str, **requirements: Any) -> dict[str, Any]:
        payload = self.get_models({"model_id": model_id, "limit": 1})
        model = next((item for item in payload.get("models", []) if item.get("id", item.get("model_id")) == model_id), None)
        return check_capabilities(model, **requirements) if model else {"ok": False, "issues": [f"Model {model_id} was not found in the catalogue"]}

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
        body: Optional[Any] = None,
        timeout: float | None = None,
        max_retries: int | None = None,
        idempotency_key: str | None = None,
    ) -> Any:
        return self._client.request(method, path, query=query, headers=headers, body=body, timeout=timeout,
                                    max_retries=max_retries, idempotency_key=idempotency_key)

    def request_with_response(
        self,
        method: str,
        path: str,
        *,
        query: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
        body: Optional[Any] = None,
        timeout: float | None = None,
        max_retries: int | None = None,
        idempotency_key: str | None = None,
    ) -> RawResponse[Any]:
        return self._client.request_with_response(method, path, query=query, headers=headers, body=body, timeout=timeout,
                                                  max_retries=max_retries, idempotency_key=idempotency_key)

    def get_model_deprecation_info(self, model_id: str) -> Optional[ModelLifecycleInfo]:
        normalized_model_id = _as_trimmed_string(model_id)
        if not normalized_model_id:
            return None
        return self._resolve_model_lifecycle(normalized_model_id)

    def validate_model(self, model_id: str) -> dict[str, Any]:
        info = self.get_model_deprecation_info(model_id)
        if not info:
            return {"ok": True, "info": None}
        if not _is_model_requestable_for_inference(info):
            return {"ok": False, "info": info, "reason": _build_inactive_model_request_message(info)}
        return {"ok": True, "info": info}

    def _maybe_warn_for_payload(self, payload: dict[str, Any] | None) -> None:
        model_id = _extract_model_id_from_payload(payload)
        if not model_id:
            return
        self._ensure_model_requestable(model_id)
        self._maybe_warn_for_model(model_id)

    def _ensure_model_requestable(self, model_id: str) -> None:
        normalized_model_id = _as_trimmed_string(model_id)
        if not normalized_model_id:
            return
        lifecycle = self._resolve_model_lifecycle(normalized_model_id)
        if not lifecycle:
            return
        if _is_model_requestable_for_inference(lifecycle):
            return
        raise ValueError(_build_inactive_model_request_message(lifecycle))

    def _maybe_warn_for_model(self, model_id: str) -> None:
        if not self._enable_deprecation_warnings:
            return
        normalized_model_id = _as_trimmed_string(model_id)
        if not normalized_model_id:
            return
        lifecycle = self._resolve_model_lifecycle(normalized_model_id)
        if not lifecycle or lifecycle["status"] == "active":
            return

        message = lifecycle.get("message") or _build_lifecycle_message(
            lifecycle["status"],
            lifecycle["model_id"],
            lifecycle.get("deprecation_date"),
            lifecycle.get("retirement_date"),
            lifecycle.get("replacement_model_id"),
        )
        if not message:
            return

        if self._warnings_as_errors:
            raise ValueError(message)

        if normalized_model_id in self._warned_models:
            return
        self._warned_models.add(normalized_model_id)

        if self._logger:
            self._logger("warn", message, dict(lifecycle))
            return
        warnings.warn(message, UserWarning, stacklevel=3)

    def _resolve_model_lifecycle(self, model_id: str) -> Optional[ModelLifecycleInfo]:
        if model_id in self._model_lifecycle_cache:
            return self._model_lifecycle_cache[model_id]

        try:
            payload = self.request(
                "GET",
                "/data/models",
                query={"model_id": model_id, "limit": 1},
            )
        except Exception:
            self._model_lifecycle_cache[model_id] = None
            return None

        rows = payload.get("models")
        if not isinstance(rows, list):
            self._model_lifecycle_cache[model_id] = None
            return None

        model_row = None
        for row in rows:
            if not isinstance(row, dict):
                continue
            row_model_id = _as_trimmed_string(row.get("model_id"))
            if row_model_id == model_id:
                model_row = row
                break

        if not model_row:
            self._model_lifecycle_cache[model_id] = None
            return None

        lifecycle = _to_model_lifecycle_info(model_row, model_id)
        self._model_lifecycle_cache[model_id] = lifecycle
        return lifecycle

    def _capture_success(
        self,
        *,
        endpoint: str,
        request: dict[str, Any],
        response: Any,
        started_at: float,
        stream: bool = False,
        chunk_count: Optional[int] = None,
        status_code: Optional[int] = None,
    ) -> None:
        self._devtools.capture_success(
            endpoint=endpoint,
            request=request,
            response=response,
            duration_ms=(time.time() - started_at) * 1000,
            stream=stream,
            chunk_count=chunk_count,
            status_code=status_code,
        )

    def _capture_error(
        self,
        *,
        endpoint: str,
        request: dict[str, Any],
        error: Exception,
        started_at: float,
        stream: bool = False,
        chunk_count: Optional[int] = None,
        status_code: Optional[int] = None,
    ) -> None:
        self._devtools.capture_error(
            endpoint=endpoint,
            request=request,
            error=error,
            duration_ms=(time.time() - started_at) * 1000,
            stream=stream,
            chunk_count=chunk_count,
            status_code=status_code,
        )

    def _run_traced(
        self,
        *,
        endpoint: str,
        request: dict[str, Any],
        call: Callable[[], dict[str, Any]],
    ) -> dict[str, Any]:
        started = time.time()
        try:
            response = call()
            self._capture_success(
                endpoint=endpoint,
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint=endpoint,
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def _coming_soon(self, endpoint: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "status": "coming_soon",
            "endpoint": endpoint,
            "message": self._coming_soon_message,
            "payload": payload or {},
        }

    def generate_text(self, request: models.ChatCompletionsRequest | ChatCompletionsParams) -> dict[str, Any]:
        payload = dict(request)
        payload["stream"] = False
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createChatCompletion(self._client, body=payload)
            self._capture_success(
                endpoint="chat.completions",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="chat.completions",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def stream_text(self, request: models.ChatCompletionsRequest | ChatCompletionsParams) -> Iterator[str]:
        payload = dict(request)
        payload["stream"] = True
        self._maybe_warn_for_payload(payload)
        client_timeout = self._timeout
        started = time.time()
        chunk_count = 0
        status_code: Optional[int] = None
        try:
            with self._client.stream(
                "POST",
                f"{self._base_url}/chat/completions",
                headers={**self._headers, "Content-Type": "application/json"},
                json=payload,
                timeout=client_timeout,
            ) as resp:
                status_code = resp.status_code
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line:
                        continue
                    chunk_count += 1
                    yield line.decode("utf-8") if isinstance(line, (bytes, bytearray)) else str(line)
            self._capture_success(
                endpoint="chat.completions",
                request=payload,
                response={"chunks": chunk_count},
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
        except Exception as exc:
            self._capture_error(
                endpoint="chat.completions",
                request=payload,
                error=exc,
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
            raise

    def stream_chat(self, request: models.ChatCompletionsRequest | ChatCompletionsParams) -> Iterator[ChatStreamChunk]:
        for line in self.stream_text(request):
            chunk = _parse_chat_stream_line(line)
            if chunk is not None:
                yield chunk

    def generate_image(self, request: models.ImagesGenerationRequest) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        return ops.createImage(self._client, body=payload)

    def generate_image_edit(self, request: models.ImagesEditRequest) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        return ops.createImageEdit(self._client, body=payload)

    def generate_embedding(self, body: dict[str, Any]) -> dict[str, Any]:
        payload = dict(body)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createEmbedding(self._client, body=payload)
            self._capture_success(
                endpoint="embeddings",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="embeddings",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def generate_moderation(self, request: models.ModerationsRequest) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createModeration(self._client, body=payload)
            self._capture_success(
                endpoint="moderations",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="moderations",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    @overload
    def make_decision(self, request: models.DecisionsRequest) -> models.DecisionsResponse: ...

    @overload
    def make_decision(self, request: models.OpenAIDecisionsRequest) -> models.OpenAIDecisionsResponse: ...

    def make_decision(self, request: models.DecisionCreateRequest) -> models.DecisionCreateResponse:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.makeDecision(self._client, body=payload)
            self._capture_success(
                endpoint="decisions.make",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="decisions.make",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def create_extraction(self, request: models.ExtractionRequest) -> models.ExtractionResponse:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createExtraction(self._client, body=payload)
            self._capture_success(endpoint="extraction.extract", request=payload, response=response, started_at=started)
            return response
        except Exception as exc:
            self._capture_error(endpoint="extraction.extract", request=payload, error=exc, started_at=started)
            raise

    def generate_three_d(self, request: models.ThreeDGenerationRequest | dict[str, Any]) -> models.ThreeDJob:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        return ops.createThreeD(self._client, body=payload)

    def get_three_d_job(self, job_id: str) -> models.ThreeDJob:
        return ops.getThreeDJob(self._client, path={"job_id": job_id})

    def get_three_d_content(self, job_id: str) -> models.ThreeDContent:
        return ops.getThreeDContent(self._client, path={"job_id": job_id})

    def generate_video(self, request: VideoCreateRequest | dict[str, Any]) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createVideo(self._client, body=payload)
            self._capture_success(
                endpoint="video.generations",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="video.generations",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def generate_music(self, request: models.MusicGenerateRequest | dict[str, Any]) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.generateMusic(self._client, body=payload)
            self._capture_success(endpoint="music.generations", request=payload, response=response, started_at=started)
            return response
        except Exception as exc:
            self._capture_error(endpoint="music.generations", request=payload, error=exc, started_at=started)
            raise

    def get_music_generation(self, music_id: str) -> dict[str, Any]:
        request = {"music_id": music_id}
        started = time.time()
        try:
            response = ops.getMusicGeneration(self._client, path={"music_id": music_id})
            self._capture_success(endpoint="music.retrieve", request=request, response=response, started_at=started)
            return response
        except Exception as exc:
            self._capture_error(endpoint="music.retrieve", request=request, error=exc, started_at=started)
            raise

    def wait_for_music(self, music_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return wait_for_job("music", music_id, self.get_music_generation, **options)

    def generate_music_and_wait(self, request: models.MusicGenerateRequest | dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return create_and_wait_for_job("music", lambda: self.generate_music(request), self.get_music_generation, **options)

    def wait_for_video(self, video_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return wait_for_job("video", video_id, self.get_video, **options)

    def generate_video_and_wait(self, request: VideoCreateRequest | dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return create_and_wait_for_job("video", lambda: self.generate_video(request), self.get_video, **options)

    def wait_for_batch(self, batch_id: str, **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return wait_for_job("batch", batch_id, self.get_batch, **options)

    def create_batch_and_wait(self, request: models.BatchRequest | dict[str, Any], **options: Unpack[JobWaitOptions]) -> dict[str, Any]:
        return create_and_wait_for_job("batch", lambda: self.create_batch(request), self.get_batch, **options)

    def list_videos(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        query = dict(params or {})
        started = time.time()
        try:
            response = ops.listVideos(self._client, query=query or None)
            self._capture_success(
                endpoint="video.list",
                request=query,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="video.list",
                request=query,
                error=exc,
                started_at=started,
            )
            raise

    def get_video(self, video_id: str) -> dict[str, Any]:
        request = {"video_id": video_id}
        started = time.time()
        try:
            response = ops.getVideo(self._client, path={"video_id": video_id})
            self._capture_success(
                endpoint="video.retrieve",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="video.retrieve",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def get_video_content(self, video_id: str) -> bytes:
        url = f"{self._base_url}/videos/{video_id}/content"
        response = self._client.get(url, headers=self._headers, timeout=self._timeout)
        response.raise_for_status()
        return response.content

    def get_video_download_url(self, video_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self.request("POST", f"/videos/{video_id}/download_url", body=params or {})

    def cancel_video(self, video_id: str) -> dict[str, Any]:
        request = {"video_id": video_id}
        started = time.time()
        try:
            response = self.request("POST", f"/videos/{video_id}/cancel")
            self._capture_success(
                endpoint="video.cancel",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="video.cancel",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def delete_video(self, video_id: str) -> dict[str, Any]:
        return ops.deleteVideo(self._client, path={"video_id": video_id})

    def list_video_models(self) -> dict[str, Any]:
        return self.request("GET", "/videos/models")

    def generate_transcription(self, body: dict[str, Any]) -> dict[str, Any]:
        """Transcribe audio. With `file`, sends multipart/form-data. `file` is a `{"file_name", "content",
        "content_type"}` dict, bytes or a binary file object (name from `filename`, else the file's own
        name; its extension names the format), or a `pathlib.Path`. A plain `str` is not a file.
        Without `file`, sends JSON for `file_url`, `file_id` or `s3_presigned_url` requests."""
        payload = dict(body)
        self._maybe_warn_for_payload(payload)
        if payload.get("file") is not None:
            return self._post_audio_form("/audio/transcriptions", payload)
        return ops.createTranscription(self._client, body=payload)

    def generate_translation(self, body: dict[str, Any]) -> dict[str, Any]:
        """Translate audio to English. The gateway requires `file`, sent as multipart/form-data; it takes
        the same file values as `generate_transcription`."""
        payload = dict(body)
        self._maybe_warn_for_payload(payload)
        if payload.get("file") is not None:
            return self._post_audio_form("/audio/translations", payload)
        return ops.createTranslation(self._client, body=payload)

    def _post_audio_form(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        from .transport import decode_response
        fields = dict(payload)
        file, filename, content_type = fields.pop("file"), fields.pop("filename", None), fields.pop("content_type", None)
        with upload_input(file, filename, content_type) as part:
            with self._client.stream("POST", self._base_url + path, files=[("file", part), *form_fields(fields)]) as response:
                response.read()
                return decode_response(response)

    def generate_speech(self, body: models.AudioSpeechRequest) -> bytes:
        payload = dict(body)
        self._maybe_warn_for_payload(payload)
        return ops.createSpeech(self._client, body=payload)

    def generate_response(self, request: models.ResponsesRequest) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createResponse(self._client, body=payload)
            self._capture_success(
                endpoint="responses",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="responses",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def stream_response(self, request: models.ResponsesRequest) -> Iterator[str]:
        payload = dict(request)
        payload["stream"] = True
        self._maybe_warn_for_payload(payload)
        started = time.time()
        chunk_count = 0
        status_code: Optional[int] = None
        try:
            with self._client.stream(
                "POST",
                f"{self._base_url}/responses",
                headers={**self._headers, "Content-Type": "application/json"},
                json=payload,
                timeout=self._timeout,
            ) as resp:
                status_code = resp.status_code
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line:
                        continue
                    chunk_count += 1
                    yield line.decode("utf-8") if isinstance(line, (bytes, bytearray)) else str(line)
            self._capture_success(
                endpoint="responses",
                request=payload,
                response={"chunks": chunk_count},
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
        except Exception as exc:
            self._capture_error(
                endpoint="responses",
                request=payload,
                error=exc,
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
            raise

    def stream_responses(self, request: models.ResponsesRequest) -> Iterator[ResponseStreamChunk]:
        yield from _iter_response_stream_chunks(self.stream_response(request))

    def generate_message(self, request: models.AnthropicMessagesRequest) -> dict[str, Any]:
        payload = dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createAnthropicMessage(self._client, body=payload)
            self._capture_success(
                endpoint="messages",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="messages",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def stream_messages(self, request: models.AnthropicMessagesRequest) -> Iterator[str]:
        payload = dict(request)
        payload["stream"] = True
        self._maybe_warn_for_payload(payload)
        started = time.time()
        chunk_count = 0
        status_code: Optional[int] = None
        try:
            with self._client.stream(
                "POST",
                f"{self._base_url}/messages",
                headers={**self._headers, "Content-Type": "application/json"},
                json=payload,
                timeout=self._timeout,
            ) as resp:
                status_code = resp.status_code
                resp.raise_for_status()
                for line in resp.iter_lines():
                    if not line:
                        continue
                    chunk_count += 1
                    yield line.decode("utf-8") if isinstance(line, (bytes, bytearray)) else str(line)
            self._capture_success(
                endpoint="messages",
                request=payload,
                response={"chunks": chunk_count},
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
        except Exception as exc:
            self._capture_error(
                endpoint="messages",
                request=payload,
                error=exc,
                started_at=started,
                stream=True,
                chunk_count=chunk_count,
                status_code=status_code,
            )
            raise

    def stream_message(self, request: models.AnthropicMessagesRequest) -> Iterator[MessageStreamChunk]:
        for line in self.stream_messages(request):
            chunk = _parse_message_stream_line(line)
            if chunk is not None:
                yield chunk

    def create_batch(self, request: models.BatchRequest | dict[str, Any]) -> dict[str, Any]:
        payload = request if isinstance(request, dict) else dict(request)
        self._maybe_warn_for_payload(payload)
        started = time.time()
        try:
            response = ops.createBatch(self._client, body=payload)
            self._capture_success(
                endpoint="batches.create",
                request=payload,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="batches.create",
                request=payload,
                error=exc,
                started_at=started,
            )
            raise

    def list_batches(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        query = dict(params or {})
        started = time.time()
        try:
            response = self.request("GET", "/batches", query=query or None)
            self._capture_success(
                endpoint="batches.list",
                request=query,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="batches.list",
                request=query,
                error=exc,
                started_at=started,
            )
            raise

    def list_batch_models(self) -> dict[str, Any]:
        return self.request("GET", "/batches/models")

    def stream_batch_results(self, batch_id: str) -> Iterator[bytes]:
        """Stream batch JSONL. Close the iterator when stopping early."""
        url = f"{self._base_url}/batches/{quote(batch_id, safe='')}/results"
        with self._client.stream("GET", url, headers={**self._headers, "Accept": "application/x-ndjson"}, timeout=self._timeout, follow_redirects=False) as response:
            response.raise_for_status()
            yield from response.iter_bytes()

    def get_batch(self, batch_id: str) -> dict[str, Any]:
        request = {"batch_id": batch_id}
        started = time.time()
        try:
            response = ops.retrieveBatch(self._client, path={"batch_id": batch_id})
            self._capture_success(
                endpoint="batches.retrieve",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="batches.retrieve",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def cancel_batch(self, batch_id: str) -> dict[str, Any]:
        request = {"batch_id": batch_id}
        started = time.time()
        try:
            response = ops.cancelBatch(self._client, path={"batch_id": batch_id})
            self._capture_success(
                endpoint="batches.cancel",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="batches.cancel",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def list_files(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return ops.listFiles(self._client, query=params or {})

    def get_file(self, file_id: str) -> dict[str, Any]:
        return ops.retrieveFile(self._client, path={"file_id": file_id})

    def get_file_content(self, file_id: str) -> bytes:
        url = f"{self._base_url}/files/{file_id}/content"
        response = self._client.get(url, headers=self._headers, timeout=self._timeout)
        response.raise_for_status()
        return response.content

    def upload_file(self, *, purpose: Optional[str] = None, file: Any = None, filename: Optional[str] = None,
                    content_type: Optional[str] = None, model: Optional[str] = None, provider: Optional[str] = None) -> dict[str, Any]:
        """Upload a batch input file. `file` is a `{"file_name", "content", "content_type"}` dict, bytes or a
        binary file object (name from `filename`, else the file's own name), or a `pathlib.Path`; a plain
        `str` is not a file. `content_type` defaults to a guess from the filename extension.
        `model` and `provider` go in the query string so the gateway can place the file."""
        from .transport import decode_response
        query = {key: value for key, value in (("model", model), ("provider", provider)) if value}
        with upload_input(file, filename, content_type) as value:
            with self._client.stream("POST", self._base_url + "/batches/files", params=query or None, files={"file": value},
                                     data={"purpose": purpose} if purpose else {}) as response:
                response.read()
                return decode_response(response)

    def get_models(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="models.list",
            request=request,
            call=lambda: ops.listModels(self._client, query=request),
        )

    def get_model_endpoint_capabilities(
        self,
        model_id: str,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if model_id.count("/") != 1:
            raise ValueError("model_id must use author/slug format")
        author, slug = model_id.split("/", 1)
        if not author or not slug:
            raise ValueError("model_id must use author/slug format")
        request = params or {}
        return self._run_traced(
            endpoint="models.capabilities",
            request={"model": model_id, **request},
            call=lambda: ops.listModelEndpoints(
                self._client,
                path={"author": author, "slug": slug},
                query=request,
            ),
        )

    def check_model_parameters(
        self,
        model_id: str,
        parameter_values: dict[str, Any],
        *,
        endpoint: str | None = None,
        provider: str | list[str] | None = None,
    ) -> dict[str, Any]:
        capabilities = self.get_model_endpoint_capabilities(model_id)
        return check_parameter_support(
            capabilities,
            parameter_values,
            endpoint=endpoint,
            provider=provider,
        )

    def preflight_request(
        self,
        request: dict[str, Any],
        *,
        endpoint: str | None = None,
        provider: str | list[str] | None = None,
    ) -> dict[str, Any]:
        model = str(request.get("model") or "").strip()
        if not model:
            raise ValueError("preflight requires request['model']")
        checked = {key: value for key, value in request.items() if key not in PREFLIGHT_STRUCTURAL_FIELDS and value is not None}
        lifecycle = self.validate_model(model)
        parameters = self.check_model_parameters(model, checked, endpoint=endpoint, provider=provider)
        return {
            "ok": bool(lifecycle.get("ok")) and bool(parameters.get("ok")),
            "model": model,
            "checked_parameters": checked,
            "lifecycle": lifecycle,
            "parameter_support": parameters,
        }

    def list_team_models(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="models.team",
            request=request,
            call=lambda: ops.listTeamModels(self._client, query=request),
        )

    def list_endpoints(self) -> dict[str, Any]:
        return self._run_traced(
            endpoint="endpoints.list",
            request={},
            call=lambda: ops.listEndpoints(self._client),
        )

    def list_organisations(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="organisations.list",
            request=request,
            call=lambda: ops.listOrganisations(self._client, query=request),
        )

    def list_pricing_models(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="pricing.models",
            request=request,
            call=lambda: ops.listPricingModels(self._client, query=request),
        )

    def calculate_pricing(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._run_traced(
            endpoint="pricing.calculate",
            request=payload,
            call=lambda: ops.calculatePricing(self._client, body=payload),
        )

    def list_api_keys(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="provisioning.keys.list",
            request=request,
            call=lambda: ops.listApiKeys(self._client, query=request),
        )

    def create_api_key(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._run_traced(
            endpoint="provisioning.keys.create",
            request=payload,
            call=lambda: ops.createApiKey(self._client, body=payload),
        )

    def get_api_key(self, key_id: str) -> dict[str, Any]:
        request = {"id": key_id}
        return self._run_traced(
            endpoint="provisioning.keys.get",
            request=request,
            call=lambda: ops.getApiKey(self._client, path={"id": key_id}),
        )

    def update_api_key(self, key_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        request = {"id": key_id, "body": payload}
        return self._run_traced(
            endpoint="provisioning.keys.update",
            request=request,
            call=lambda: ops.updateApiKey(self._client, path={"id": key_id}, body=payload),
        )

    def delete_api_key(self, key_id: str) -> dict[str, Any]:
        request = {"id": key_id}
        return self._run_traced(
            endpoint="provisioning.keys.delete",
            request=request,
            call=lambda: ops.deleteApiKey(self._client, path={"id": key_id}),
        )

    def list_workspaces(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="provisioning.workspaces.list",
            request=request,
            call=lambda: ops.listWorkspaces(self._client, query=request),
        )

    def get_workspace(self, workspace_id: str) -> dict[str, Any]:
        request = {"id": workspace_id}
        return self._run_traced(
            endpoint="provisioning.workspaces.get",
            request=request,
            call=lambda: ops.getWorkspace(self._client, path={"id": workspace_id}),
        )

    def create_workspace(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._run_traced(
            endpoint="provisioning.workspaces.create",
            request=payload,
            call=lambda: ops.createWorkspace(self._client, body=payload),
        )

    def update_workspace(self, workspace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        request = {"id": workspace_id, "body": payload}
        return self._run_traced(
            endpoint="provisioning.workspaces.update",
            request=request,
            call=lambda: ops.updateWorkspace(self._client, path={"id": workspace_id}, body=payload),
        )

    def delete_workspace(self, workspace_id: str) -> dict[str, Any]:
        request = {"id": workspace_id}
        return self._run_traced(
            endpoint="provisioning.workspaces.delete",
            request=request,
            call=lambda: ops.deleteWorkspace(self._client, path={"id": workspace_id}),
        )

    def get_current_api_key(self) -> dict[str, Any]:
        return self._run_traced(
            endpoint="key.current",
            request={},
            call=lambda: ops.getCurrentApiKey(self._client),
        )

    def get_health(self) -> dict[str, Any]:
        request: dict[str, Any] = {}
        started = time.time()
        try:
            response = self.request("GET", "/health")
            self._capture_success(
                endpoint="health",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="health",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def get_generation(self, generation_id: str) -> dict[str, Any]:
        request = {"id": generation_id}
        started = time.time()
        try:
            response = ops.getGeneration(self._client, query={"id": generation_id})
            self._capture_success(
                endpoint="generations.retrieve",
                request=request,
                response=response,
                started_at=started,
            )
            return response
        except Exception as exc:
            self._capture_error(
                endpoint="generations.retrieve",
                request=request,
                error=exc,
                started_at=started,
            )
            raise

    def get_async_job_websocket_url(
        self,
        kind: Literal["batch", "video"],
        job_id: str,
        *,
        interval_ms: Optional[int] = None,
        close_on_terminal: Optional[bool] = None,
    ) -> str:
        normalized_job_id = str(job_id or "").strip()
        if not normalized_job_id:
            raise ValueError("job_id is required")

        parsed = urlparse(self._base_url)
        scheme = "wss" if parsed.scheme == "https" else "ws"
        query: dict[str, str] = {}
        if interval_ms is not None:
            query["interval_ms"] = str(interval_ms)
        if close_on_terminal is not None:
            query["close_on_terminal"] = "true" if close_on_terminal else "false"
        path = f"{parsed.path.rstrip('/')}/async/{quote(kind)}/{quote(normalized_job_id)}/ws"
        return urlunparse((scheme, parsed.netloc, path, "", urlencode(query), ""))

    def list_providers(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="providers",
            request=request,
            call=lambda: ops.listProviders(self._client, query=request),
        )

    def get_credits(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="credits",
            request=request,
            call=lambda: ops.getCredits(self._client, query=request),
        )

    def get_activity(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="activity",
            request=request,
            call=lambda: ops.getActivity(self._client, query=request),
        )

    def get_analytics(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        request = params or {}
        return self._run_traced(
            endpoint="analytics",
            request=request,
            call=lambda: ops.getActivityAlias(self._client, query=request),
        )

    def list_provisioning_keys(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self.list_api_keys(params)

    def create_provisioning_key(self, body: dict[str, Any]) -> dict[str, Any]:
        return self.create_api_key(body)

    def get_provisioning_key(self, key_id: str) -> dict[str, Any]:
        return self.get_api_key(key_id)

    def update_provisioning_key(self, key_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return self.update_api_key(key_id, body)

    def delete_provisioning_key(self, key_id: str) -> dict[str, Any]:
        return self.delete_api_key(key_id)


def _extract_model_id_from_payload(payload: dict[str, Any] | None) -> Optional[str]:
    if not isinstance(payload, dict):
        return None

    direct = _as_trimmed_string(payload.get("model")) or _as_trimmed_string(payload.get("model_id"))
    if direct:
        return direct

    for key in ("body", "payload", "request", "params"):
        nested = payload.get(key)
        if not isinstance(nested, dict):
            continue
        nested_model = _as_trimmed_string(nested.get("model")) or _as_trimmed_string(nested.get("model_id"))
        if nested_model:
            return nested_model

    return None


def _parse_chat_stream_line(line: str) -> Optional[ChatStreamChunk]:
    parsed = _parse_sse_json(line)
    if parsed is None:
        return None
    if not isinstance(parsed, dict):
        return {"text": "", "usage": None, "reasoning_tokens": None, "raw": parsed}

    usage = _extract_usage(parsed)
    parsed["text"] = _extract_chat_stream_text(parsed)
    parsed["usage"] = usage
    parsed["reasoning_tokens"] = _extract_reasoning_tokens(usage)
    return parsed  # type: ignore[return-value]


def _iter_response_stream_chunks(lines: Iterator[str]) -> Iterator[ResponseStreamChunk]:
    # An SSE event is named on its `event:` line; data that does not name itself takes that name.
    event_name: Optional[str] = None
    for line in lines:
        if line.startswith("event:"):
            event_name = line[6:].strip() or None
            continue
        is_data = line.startswith("data:")
        chunk = _parse_response_stream_line(line, event_name if is_data else None)
        if is_data:
            event_name = None
        if chunk is not None:
            yield chunk


def _parse_response_stream_line(line: str, event_name: Optional[str] = None) -> Optional[ResponseStreamChunk]:
    parsed = _parse_sse_json(line)
    if parsed is None:
        return None
    if not isinstance(parsed, dict):
        return {"text": "", "usage": None, "reasoning_tokens": None, "raw": parsed}

    if event_name and not isinstance(parsed.get("type"), str):
        parsed["type"] = event_name
    usage = _extract_usage(parsed)
    # A `.done` event repeats text already streamed as deltas; `text` becomes empty and the full text moves to `full_text`.
    if _is_done_event(parsed) and isinstance(parsed.get("text"), str):
        parsed["full_text"] = parsed["text"]
    parsed["text"] = _extract_response_stream_text(parsed)
    parsed["usage"] = usage
    parsed["reasoning_tokens"] = _extract_reasoning_tokens(usage)
    return parsed  # type: ignore[return-value]


def _parse_message_stream_line(line: str) -> Optional[MessageStreamChunk]:
    parsed = _parse_sse_json(line)
    if parsed is None:
        return None
    if not isinstance(parsed, dict):
        return {"text": "", "usage": None, "reasoning_tokens": None, "raw": parsed}

    usage = _extract_usage(parsed)
    parsed["text"] = _extract_message_stream_text(parsed)
    parsed["usage"] = usage
    parsed["reasoning_tokens"] = _extract_reasoning_tokens(usage)
    return parsed  # type: ignore[return-value]


# SSE field lines that never carry a payload: `event:`, `id:`, `retry:` and `:` comments.
_SSE_NON_DATA_PREFIXES = ("event:", "id:", "retry:", ":")


_SSE_DECODER = json.JSONDecoder()


def _parse_sse_json(line: str) -> Optional[Any]:
    # Decode the common object payload in place, skipping the SSE prefix.
    if line.startswith("data: {"):
        try:
            value, end = _SSE_DECODER.raw_decode(line, 6)
        except json.JSONDecodeError:
            return line[5:].strip()
        if end == len(line) or line[end:].isspace():
            return value
        return line[5:].strip()

    if not line.startswith("data:") and line.lstrip().startswith(_SSE_NON_DATA_PREFIXES):
        return None
    data = line[5:].strip() if line.startswith("data:") else line.strip()
    if not data or data == "[DONE]":
        return None
    try:
        return json.loads(data)
    except json.JSONDecodeError:
        return data


def _extract_chat_stream_text(chunk: dict[str, Any]) -> str:
    choices = chunk.get("choices")
    if not isinstance(choices, list):
        return ""
    parts: list[str] = []
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        delta = choice.get("delta")
        if not isinstance(delta, dict):
            continue
        content = delta.get("content")
        if isinstance(content, str):
            parts.append(content)
    return "".join(parts)


def _is_done_event(chunk: dict[str, Any]) -> bool:
    event_type = chunk.get("type")
    return isinstance(event_type, str) and event_type.endswith(".done")


def _extract_response_stream_text(chunk: dict[str, Any]) -> str:
    """Text streamed by this event.

    Only delta events add text: `.done`, `response.completed` and other typed events repeat
    what the deltas already sent, so joining `text` gives the answer once.
    """
    if isinstance(chunk.get("delta"), str):
        return chunk["delta"]
    event_type = chunk.get("type")
    if isinstance(event_type, str) and not event_type.endswith(".delta"):
        return ""
    if isinstance(chunk.get("text"), str):
        return chunk["text"]
    if isinstance(chunk.get("output_text"), str):
        return chunk["output_text"]
    response = chunk.get("response")
    if isinstance(response, dict) and isinstance(response.get("output_text"), str):
        return response["output_text"]
    return ""


def _extract_message_stream_text(chunk: dict[str, Any]) -> str:
    delta = chunk.get("delta")
    if isinstance(delta, dict) and isinstance(delta.get("text"), str):
        return delta["text"]
    if isinstance(chunk.get("text"), str):
        return chunk["text"]
    content_block = chunk.get("content_block")
    if isinstance(content_block, dict) and isinstance(content_block.get("text"), str):
        return content_block["text"]
    return ""


def _extract_usage(chunk: dict[str, Any]) -> Optional[dict[str, Any]]:
    usage = chunk.get("usage")
    if isinstance(usage, dict):
        return usage
    response = chunk.get("response")
    if isinstance(response, dict) and isinstance(response.get("usage"), dict):
        return response["usage"]
    message = chunk.get("message")
    if isinstance(message, dict) and isinstance(message.get("usage"), dict):
        return message["usage"]
    return None


def _extract_reasoning_tokens(usage: Optional[dict[str, Any]]) -> Optional[int]:
    if not usage:
        return None

    for value in (
        usage.get("reasoningTokens"),
        usage.get("reasoning_tokens"),
        _nested_value(usage, "completion_tokens_details", "reasoning_tokens"),
        _nested_value(usage, "output_tokens_details", "reasoning_tokens"),
    ):
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        if isinstance(value, float) and value.is_integer():
            return int(value)
    return None


def _nested_value(data: dict[str, Any], key: str, nested_key: str) -> Any:
    value = data.get(key)
    if not isinstance(value, dict):
        return None
    return value.get(nested_key)


def _to_model_lifecycle_info(model: dict[str, Any], fallback_model_id: str) -> ModelLifecycleInfo:
    lifecycle_obj = model.get("lifecycle")
    lifecycle = lifecycle_obj if isinstance(lifecycle_obj, dict) else {}
    model_id = _as_trimmed_string(model.get("model_id")) or fallback_model_id
    source_status = _as_trimmed_string(model.get("status")) or _as_trimmed_string(lifecycle.get("status"))

    deprecation_date = _as_trimmed_string(lifecycle.get("deprecation_date")) or _as_trimmed_string(
        model.get("deprecation_date")
    )
    retirement_date = _as_trimmed_string(lifecycle.get("retirement_date")) or _as_trimmed_string(
        model.get("retirement_date")
    )
    status = _normalize_lifecycle_status(
        _as_trimmed_string(lifecycle.get("status")) or _as_trimmed_string(model.get("status")),
        deprecation_date,
        retirement_date,
    )
    replacement_model_id = _as_trimmed_string(lifecycle.get("replacement_model_id"))
    message = _as_trimmed_string(lifecycle.get("message")) or _build_lifecycle_message(
        status, model_id, deprecation_date, retirement_date, replacement_model_id
    )

    return {
        "model_id": model_id,
        "status": status,
        "source_status": source_status,
        "deprecation_date": deprecation_date,
        "retirement_date": retirement_date,
        "replacement_model_id": replacement_model_id,
        "message": message,
    }


def _normalize_lifecycle_status(
    status: Optional[str], deprecation_date: Optional[str], retirement_date: Optional[str]
) -> Literal["active", "deprecated", "retired"]:
    now = datetime.now(timezone.utc)

    retirement_dt = _parse_iso_datetime(retirement_date)
    if retirement_dt and retirement_dt <= now:
        return "retired"

    normalized = (status or "").strip().lower()
    if normalized == "retired":
        return "retired"

    deprecation_dt = _parse_iso_datetime(deprecation_date)
    if deprecation_dt and deprecation_dt <= now:
        return "deprecated"
    if normalized == "deprecated":
        return "deprecated"

    return "active"


def _build_lifecycle_message(
    status: Literal["active", "deprecated", "retired"],
    model_id: str,
    deprecation_date: Optional[str],
    retirement_date: Optional[str],
    replacement_model_id: Optional[str],
) -> Optional[str]:
    replacement = f' Use "{replacement_model_id}" instead.' if replacement_model_id else ""
    if status == "retired":
        if retirement_date:
            return f'[phaseo] Model "{model_id}" is retired as of {retirement_date}.{replacement}'
        return f'[phaseo] Model "{model_id}" is retired.{replacement}'
    if status == "deprecated":
        if retirement_date:
            return (
                f'[phaseo] Model "{model_id}" is deprecated and scheduled for retirement on {retirement_date}.'
                f"{replacement}"
            )
        if deprecation_date:
            return f'[phaseo] Model "{model_id}" has been deprecated since {deprecation_date}.{replacement}'
        return f'[phaseo] Model "{model_id}" is deprecated.{replacement}'
    return None


_ACTIVE_MODEL_SOURCE_STATUSES = {"active", "available"}
_INACTIVE_MODEL_SOURCE_STATUSES = {
    "deprecated",
    "retired",
    "withheld",
    "announced",
    "rumoured",
    "rumored",
    "unavailable",
    "disabled",
    "internal",
    "private",
    "removed",
    "sunset",
    "eol",
    "end_of_life",
    "end-of-life",
}


def _normalize_source_status(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    normalized = value.strip().lower()
    return normalized or None


def _is_model_requestable_for_inference(info: ModelLifecycleInfo) -> bool:
    if info.get("status") != "active":
        return False
    source_status = _normalize_source_status(info.get("source_status"))
    if not source_status:
        return True
    if source_status in _ACTIVE_MODEL_SOURCE_STATUSES:
        return True
    if source_status in _INACTIVE_MODEL_SOURCE_STATUSES:
        return False
    return False


def _build_inactive_model_request_message(info: ModelLifecycleInfo) -> str:
    status = info.get("status")
    if status != "active":
        fallback = _build_lifecycle_message(
            status or "retired",
            info.get("model_id") or "unknown-model",
            info.get("deprecation_date"),
            info.get("retirement_date"),
            info.get("replacement_model_id"),
        )
        return info.get("message") or fallback or f'Model "{info.get("model_id")}" is not active for inference.'

    source_status = _normalize_source_status(info.get("source_status")) or "unknown"
    replacement = (
        f' Use "{info.get("replacement_model_id")}" instead.'
        if info.get("replacement_model_id")
        else ""
    )
    return (
        f'[phaseo] Model "{info.get("model_id")}" is not active for inference '
        f"(status: {source_status}).{replacement}"
    )


def _parse_iso_datetime(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    if raw.endswith("Z"):
        raw = f"{raw[:-1]}+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


def _as_trimmed_string(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    return normalized or None


__all__ = [
    "__version__",
    "ApiKeyProvider",
    "github_actions_token",
    "vercel_token",
    "APIResponse",
    "AsyncPhaseo",
    "AsyncJobHandle",
    "AsyncRealtime",
    "RealtimeSession",
    "RealtimeSessionClosedError",
    "realtime_final_bill",
    "JobHandle",
    "PhaseoHTTPError",
    "RawResponse",
    "StructuredOutputError",
    "StreamResponseError",
    "batch_results",
    "check_capabilities",
    "check_parameter_support",
    "collect_async_stream",
    "collect_stream",
    "download_to",
    "match_batch_result",
    "output_text",
    "parse_output",
    "request_trace_url",
    "JobWaitOptions",
    "JobTimeoutError",
    "JobCancelledError",
    "JobFailedError",
    "Phaseo",
    "PhaseoLogLevel",
    "PhaseoLogger",
    "ChatCompletionsParams",
    "ChatStreamChunk",
    "MessageStreamChunk",
    "KnownModelId",
    "MODEL_IDS",
    "ModelLifecycleInfo",
    "ModelIds",
    "ModelId",
    "ResponseStreamChunk",
    "compute_async_webhook_signature",
    "create_phaseo_devtools",
    "verify_async_webhook_signature",
    "models",
    "ops",
]
