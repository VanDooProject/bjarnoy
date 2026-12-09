using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

public sealed record DiscordUser(string Id, string GlobalName, string Username);

/// <summary>
/// Stands in for discord.com. <c>/oauth2/token</c> hands the authorisation code back as the access token (after checking
/// the PKCE verifier against the challenge sent at start), <c>/users/@me</c> maps it to a <see cref="DiscordUser"/>.
/// Two magic codes simulate failures: <c>boom500</c> answers 500, <c>timeout</c> times out.
/// </summary>
public sealed class DiscordStub : HttpMessageHandler
{
    public const string ServerErrorCode = "boom500";

    public const string TimeoutCode = "timeout";

    public Dictionary<string, DiscordUser> Users { get; } = [];

    /// <summary>The <c>code_challenge</c> the authorize URL carried, per authorisation code the test will present.</summary>
    public Dictionary<string, string> Challenges { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.RequestUri!.AbsolutePath == "/api/oauth2/token")
        {
            var form = await request.Content!.ReadAsStringAsync(cancellationToken);
            var fields = System.Web.HttpUtility.ParseQueryString(form);
            Assert.Equal("authorization_code", fields["grant_type"]);
            Assert.Equal("test-client", fields["client_id"]);
            Assert.Equal("test-secret", fields["client_secret"]);
            Assert.Equal("https://bjarnoy.test/api/v1/auth/external/discord/callback", fields["redirect_uri"]);

            var code = fields["code"]!;
            if (code == ServerErrorCode)
            {
                return new HttpResponseMessage(HttpStatusCode.InternalServerError);
            }

            if (code == TimeoutCode)
            {
                throw new TaskCanceledException("simulated timeout");
            }

            // PKCE: the verifier must hash (S256) to the challenge the browser was sent.
            var verifier = fields["code_verifier"];
            Assert.False(string.IsNullOrEmpty(verifier));
            var expected = WebEncoders.Base64UrlEncode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
            if (!Challenges.TryGetValue(code, out var challenge) || challenge != expected)
            {
                return new HttpResponseMessage(HttpStatusCode.BadRequest);
            }

            return Users.ContainsKey(code)
                ? Json(new { access_token = code, token_type = "Bearer" })
                : new HttpResponseMessage(HttpStatusCode.BadRequest);
        }

        if (request.RequestUri.AbsolutePath == "/api/users/@me")
        {
            var user = Users[request.Headers.Authorization!.Parameter!];
            return Json(new { id = user.Id, username = user.Username, global_name = user.GlobalName });
        }

        return new HttpResponseMessage(HttpStatusCode.NotFound);
    }

    private static HttpResponseMessage Json(object body) =>
        new(HttpStatusCode.OK) { Content = JsonContent.Create(body) };
}
