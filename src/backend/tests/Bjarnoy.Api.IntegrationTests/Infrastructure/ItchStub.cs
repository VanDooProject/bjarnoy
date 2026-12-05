using System.Net;
using System.Net.Http.Json;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

public sealed record ItchUser(long Id, string Username, string? DisplayName);

/// <summary>
/// Stands in for itch.io's <c>/api/1/key/me</c>: the bearer token is the key into <see cref="Users"/>; an unknown token
/// answers 403 like itch. Magic tokens: <c>boom500</c> answers 500, <c>timeout</c> times out, <c>garbage</c> answers 200
/// with a body that is not the expected shape.
/// </summary>
public sealed class ItchStub : HttpMessageHandler
{
    public const string ServerErrorToken = "boom500";

    public const string TimeoutToken = "timeout";

    public const string MalformedToken = "garbage";

    public Dictionary<string, ItchUser> Users { get; } = [];

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.RequestUri!.Host != "itch.io" || request.RequestUri.AbsolutePath != "/api/1/key/me")
        {
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
        }

        Assert.Equal("Bearer", request.Headers.Authorization?.Scheme);
        var token = request.Headers.Authorization!.Parameter!;
        switch (token)
        {
            case ServerErrorToken:
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError));
            case TimeoutToken:
                throw new TaskCanceledException("simulated timeout");
            case MalformedToken:
                return Task.FromResult(Json(new { nope = true }));
        }

        return Task.FromResult(Users.TryGetValue(token, out var user)
            ? Json(new { user = new { id = user.Id, username = user.Username, display_name = user.DisplayName } })
            : new HttpResponseMessage(HttpStatusCode.Forbidden));
    }

    private static HttpResponseMessage Json(object body) =>
        new(HttpStatusCode.OK) { Content = JsonContent.Create(body) };
}
