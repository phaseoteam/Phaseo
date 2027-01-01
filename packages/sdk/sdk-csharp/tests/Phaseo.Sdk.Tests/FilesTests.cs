using System.Net;
using System.Net.Http;
using System.Text;
using PhaseoSdk;
using Xunit;

namespace Phaseo.Sdk.Tests;

public class FilesTests
{
    [Fact]
    public async Task SpeechPreservesBytesAndErrors()
    {
        byte[] fixture = { 0, 0xff, 0x80, 10 };
        const string json = "{\"error\":{\"code\":\"invalid_input\"}}";
        var handler = new StubHttpHandler(async request =>
        {
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.Equal("/audio/speech", request.RequestUri?.AbsolutePath);
            var fail = (await request.Content!.ReadAsStringAsync()).Contains("fail");
            var response = new HttpResponseMessage(fail ? HttpStatusCode.BadRequest : HttpStatusCode.OK);
            response.Content = fail ? new StringContent(json, Encoding.UTF8, "application/json") : new ByteArrayContent(fixture);
            response.Headers.Add("x-request-id", "req_test");
            return response;
        });
        using var http = new HttpClient(handler);
        var client = new PhaseoSdk.Phaseo(apiKey: "test", basePath: "http://localhost",
            enableDeprecationWarnings: false, httpClient: http);
        Assert.Equal(fixture, await global::Phaseo.Gen.Operations.CreateSpeechAsync(client.RawClient, body: new { }));
        Assert.Equal(fixture, await client.CreateSpeech(new() { ["input"] = "ok" }));
        var error = await Assert.ThrowsAsync<global::Phaseo.Gen.ApiErrorException>(
            () => client.CreateSpeech(new() { ["input"] = "fail" }));
        Assert.Equal(400, error.StatusCode);
        Assert.Equal(json, error.ResponseBody);
        Assert.Equal("invalid_input", error.Code);
        Assert.Equal("req_test", error.RequestId);
    }

    [Fact]
    public async Task UploadFileReturnsPayload()
    {
        var handler = new StubHttpHandler(async (request) =>
        {
            if (request.RequestUri?.AbsolutePath == "/batches/files" && request.Method == HttpMethod.Post)
            {
                Assert.Equal("multipart/form-data", request.Content!.Headers.ContentType?.MediaType);
                var body = await request.Content!.ReadAsStringAsync();
                Assert.Contains("name=\"purpose\"", body);
                Assert.Contains("name=\"file\"; filename=\"file.json\"", body);
                Assert.Contains("{\"test\":true}", body);

                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        "{\"id\":\"file_123\",\"purpose\":\"batch\",\"bytes\":17}",
                        Encoding.UTF8,
                        "application/json")
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("{\"error\":\"not found\"}", Encoding.UTF8, "application/json")
            };
        });

        using var httpClient = new HttpClient(handler);
        var client = new PhaseoSdk.Phaseo(
            apiKey: "test",
            basePath: "http://localhost",
            enableDeprecationWarnings: false,
            httpClient: httpClient);

        var response = await client.UploadFile(new Dictionary<string, object>
        {
            ["purpose"] = "batch",
            ["file"] = PhaseoFile.FromBytes(Encoding.UTF8.GetBytes("{\"test\":true}"), "file.json"),
        });

        Assert.Equal("file_123", response!["id"]?.ToString());
        Assert.Equal("batch", response["purpose"]?.ToString());
    }

    [Fact]
    public async Task RetrieveFileContentReturnsBytes()
    {
        var handler = new StubHttpHandler((request) =>
        {
            if (request.RequestUri?.AbsolutePath == "/files/file_123/content")
            {
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new ByteArrayContent(Encoding.UTF8.GetBytes("{\"ok\":true}\n"))
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("{\"error\":\"not found\"}", Encoding.UTF8, "application/json")
            };
        });

        using var httpClient = new HttpClient(handler);
        var client = new PhaseoSdk.Phaseo(
            apiKey: "test",
            basePath: "http://localhost",
            enableDeprecationWarnings: false,
            httpClient: httpClient);

        var content = await client.RetrieveFileContent("file_123");

        Assert.Equal("{\"ok\":true}\n", Encoding.UTF8.GetString(content));
    }

    [Fact]
    public async Task RetrieveFileContentSurfacesApiErrors()
    {
        var handler = new StubHttpHandler((_request) =>
            new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("{\"error\":\"not found\"}", Encoding.UTF8, "application/json")
            });

        using var httpClient = new HttpClient(handler);
        var client = new PhaseoSdk.Phaseo(
            apiKey: "test",
            basePath: "http://localhost",
            enableDeprecationWarnings: false,
            httpClient: httpClient);

        await Assert.ThrowsAsync<global::Phaseo.Gen.ApiErrorException>(() => client.RetrieveFileContent("file_missing_123"));
    }

    private sealed class StubHttpHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, Task<HttpResponseMessage>> _handler;

        public StubHttpHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> handler)
        {
            _handler = handler;
        }

        public StubHttpHandler(Func<HttpRequestMessage, HttpResponseMessage> handler)
        {
            _handler = (request) => Task.FromResult(handler(request));
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return _handler(request);
        }
    }
}
