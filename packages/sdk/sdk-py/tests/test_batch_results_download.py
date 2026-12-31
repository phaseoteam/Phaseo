import asyncio
from email.message import Message
from io import BytesIO
from unittest.mock import patch

import pytest
import httpx
from phaseo import AsyncPhaseo, Phaseo, batch_results

from gen.client import Client
from gen.operations import retrieveBatchResults


def test_batch_rows_check_byte_limits_across_chunks_and_close_on_failure():
    row = '{"text":"🌊"}'.encode()
    chunks = (part for part in [row[:-3], row[-3:] + b"\n" + row, b" \n", b"{}"])
    results = batch_results(chunks, max_line_bytes=len(row))
    assert next(results) == {"text": "🌊"}
    with pytest.raises(ValueError, match="exceeds size limit"):
        next(results)
    assert next(chunks, None) is None


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-16-le", "utf-32-le"])
def test_batch_rows_preserve_encoding_detection(encoding):
    row = '{"id":1}'.encode(encoding)
    assert list(batch_results([row + b"\n"])) == [{"id": 1}]


def test_batch_rows_preserve_utf8_surrogate_handling():
    row = '{"text":"\ud800"}'.encode("utf-8", "surrogatepass")
    assert list(batch_results([row + b"\n", row])) == [{"text": "\ud800"}] * 2
    with pytest.raises(UnicodeDecodeError):
        list(batch_results([b'{"text":"\xff"}']))


def test_sync_and_async_batch_rows_handle_mixed_chunk_boundaries():
    chunks = [b'{"text":"\xf0', b'', b'\x9f\x8c\x8a"}\r\n \n{}\n{"id":', b'3}']
    expected = [{"text": "🌊"}, {}, {"id": 3}]
    assert list(batch_results(chunks)) == expected

    class Body(httpx.AsyncByteStream):
        async def __aiter__(self):
            for chunk in chunks:
                yield chunk

    async def run():
        transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=Body()))
        async with httpx.AsyncClient(transport=transport) as http:
            async with AsyncPhaseo(api_key="test", base_url="https://example.test/v1", http_client=http) as client:
                assert [row async for row in client.batches.results("batch")] == expected

    asyncio.run(run())


def test_stream_results_yields_before_completion_and_closes(monkeypatch):
    class Chunks(httpx.SyncByteStream):
        closed = False
        reads = 0

        def __iter__(self):
            for chunk in [b'{"custom_id":"one"}\n', b'{"custom_id":"two"}\n']:
                self.reads += 1
                yield chunk

        def close(self):
            self.closed = True

    chunks = Chunks()

    def handle(request):
        assert str(request.url) == "https://example.test/v1/batches/batch%201/results"
        assert request.headers["Authorization"] == "Bearer sk_test"
        return httpx.Response(200, stream=chunks)

    with httpx.Client(transport=httpx.MockTransport(handle)) as transport:
        client = Phaseo(api_key="sk_test", base_url="https://example.test/v1", http_client=transport)
        result = client.batches.stream_results("batch 1")
        assert next(result) == b'{"custom_id":"one"}\n'
        assert chunks.reads == 1
        result.close()
        assert chunks.closed


@pytest.mark.parametrize("jsonl", ["", '{"custom_id":"one"}\n', '{"custom_id":"one"}\n{"custom_id":"two"}\n'])
def test_download_preserves_jsonl(jsonl):
    response = BytesIO(jsonl.encode())
    response.headers = Message()
    response.headers["Content-Type"] = "application/x-ndjson; charset=utf-8"
    with patch("urllib.request.urlopen", return_value=response) as fetch:
        client = Client("https://example.test/v1", {"Authorization": "Bearer test-key"})
        assert retrieveBatchResults(client, path={"batch_id": "batch_123"}) == jsonl
        request = fetch.call_args.args[0]
        assert request.full_url == "https://example.test/v1/batches/batch_123/results"
        assert request.get_header("Authorization") == "Bearer test-key"
