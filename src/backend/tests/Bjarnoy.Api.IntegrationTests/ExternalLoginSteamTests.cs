using System.Net;
using System.Text.RegularExpressions;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Microsoft.AspNetCore.WebUtilities;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>Steam (OpenID 2.0) half of the external login suite; only steamcommunity.com and the Web API are stubbed.</summary>
public abstract partial class ExternalLoginEndpointsTests
{
    private const string SteamOp = "https://steamcommunity.com/openid/login";

    private static string SteamClaimedId(string steamId) => $"https://steamcommunity.com/openid/id/{steamId}";

    /// <summary>Starts a Steam flow and returns the state, the nonce and the authorize URL the browser is sent to.</summary>
    private async Task<(string State, string Nonce, Uri Authorize)> SteamStartAsync(
        HttpClient client, string intent = "login", string? returnUrl = null)
    {
        var start = await client.PostJsonAsync(
            "/api/v1/auth/external/steam/start", new ExternalStartRequest(intent, returnUrl), Ct);
        Assert.Equal(HttpStatusCode.OK, start.StatusCode);
        var body = await start.ReadStrictAsync<ExternalStartResponse>(Ct);
        var authorize = new Uri(body.RedirectUrl);
        var query = System.Web.HttpUtility.ParseQueryString(authorize.Query);
        Assert.Equal("steamcommunity.com", authorize.Host);
        Assert.Equal("/openid/login", authorize.AbsolutePath);
        Assert.Equal("http://specs.openid.net/auth/2.0", query["openid.ns"]);
        Assert.Equal("checkid_setup", query["openid.mode"]);
        Assert.Equal("http://specs.openid.net/auth/2.0/identifier_select", query["openid.identity"]);
        Assert.Equal("http://specs.openid.net/auth/2.0/identifier_select", query["openid.claimed_id"]);
        Assert.Equal(PublicBaseUrl, query["openid.realm"]);
        var returnTo = new Uri(query["openid.return_to"]!);
        Assert.Equal($"{PublicBaseUrl}/api/v1/auth/external/steam/callback", returnTo.GetLeftPart(UriPartial.Path));
        var state = System.Web.HttpUtility.ParseQueryString(returnTo.Query)["state"]!;
        return (state, body.BrowserNonce, authorize);
    }

    /// <summary>The query Steam redirects back with; <paramref name="overrides"/> replaces or (null) removes a field.</summary>
    private Dictionary<string, string?> SteamAssertion(
        Uri authorize, string state, string steamId, Dictionary<string, string?>? overrides = null)
    {
        var returnTo = System.Web.HttpUtility.ParseQueryString(authorize.Query)["openid.return_to"]!;
        var nonce = $"nonce-{Guid.NewGuid():N}";
        _steam.ValidNonces.Add(nonce);
        var fields = new Dictionary<string, string?>
        {
            ["state"] = state,
            ["openid.ns"] = "http://specs.openid.net/auth/2.0",
            ["openid.mode"] = "id_res",
            ["openid.op_endpoint"] = SteamOp,
            ["openid.claimed_id"] = SteamClaimedId(steamId),
            ["openid.identity"] = SteamClaimedId(steamId),
            ["openid.return_to"] = returnTo,
            ["openid.response_nonce"] = nonce,
            ["openid.assoc_handle"] = "1234567890",
            ["openid.signed"] = "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
            ["openid.sig"] = "c2ln",
        };
        foreach (var (key, value) in overrides ?? [])
        {
            if (value is null)
            {
                fields.Remove(key);
            }
            else
            {
                fields[key] = value;
            }
        }

        return fields;
    }

    private async Task<(string Nonce, string Location)> SteamCallbackAsync(
        HttpClient client, string steamId, string intent = "login", string? returnUrl = null,
        Dictionary<string, string?>? overrides = null)
    {
        var (state, nonce, authorize) = await SteamStartAsync(client, intent, returnUrl);
        var query = QueryHelpers.AddQueryString("/api/v1/auth/external/steam/callback", SteamAssertion(authorize, state, steamId, overrides));
        var callback = await client.GetAsync(query, Ct);
        Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
        return (nonce, callback.Headers.Location!.ToString());
    }

    private async Task<Pending> SteamCodeAsync(HttpClient client, string steamId, string intent = "login", string? returnUrl = null)
    {
        var (nonce, location) = await SteamCallbackAsync(client, steamId, intent, returnUrl);
        Assert.StartsWith("/auth/external/done?code=", location);
        return new Pending(Uri.UnescapeDataString(location["/auth/external/done?code=".Length..]), nonce);
    }

    [Fact]
    public async Task Steam_new_identity_suggests_the_persona_name_then_creates_the_account_and_logs_in_again()
    {
        const string steamId = "76561198000000001";
        _steam.Personas[steamId] = "Persona Pete";
        using var client = Client();
        var code = await SteamCodeAsync(client, steamId, returnUrl: "/world/map");

        // Every openid.* field went back to Steam with the mode swapped.
        Assert.Equal("check_authentication", _steam.LastVerification["openid.mode"]);
        Assert.Equal(SteamClaimedId(steamId), _steam.LastVerification["openid.claimed_id"]);
        Assert.Equal("c2ln", _steam.LastVerification["openid.sig"]);

        var first = await (await CompleteAsync(client, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("nameRequired", first.Status);
        Assert.Equal("steam", first.Provider);
        Assert.Equal("Persona Pete", first.SuggestedUserName);

        var userName = Unique("pete-");
        var created = await (await CompleteAsync(client, code, userName)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", created.Status);
        Assert.Equal("/world/map", created.ReturnUrl);
        Assert.Equal(userName, created.Auth!.User.UserName);

        var again = await (await CompleteAsync(client, await SteamCodeAsync(client, steamId))).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", again.Status);
        Assert.Equal(created.Auth.User.Id, again.Auth!.User.Id);
    }

    [Fact]
    public async Task Steam_persona_lookup_failure_still_logs_in_with_an_empty_suggestion()
    {
        const string steamId = "76561198000000002";
        _steam.PersonaLookupFails = true;
        using var client = Client();
        var code = await SteamCodeAsync(client, steamId);

        var response = await (await CompleteAsync(client, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("nameRequired", response.Status);
        Assert.Equal(string.Empty, response.SuggestedUserName);
    }

    [Fact]
    public async Task Steam_link_adds_the_identity_to_a_logged_in_account()
    {
        const string steamId = "76561198000000003";
        _steam.Personas[steamId] = "Linker";
        using var plain = Client();
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("link-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);

        using var authed = Client(registered.AccessToken);
        var code = await SteamCodeAsync(authed, steamId, intent: "link", returnUrl: "/settings");
        var linked = await (await CompleteAsync(authed, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);
        Assert.Equal("steam", linked.Provider);

        var viaSteam = await (await CompleteAsync(plain, await SteamCodeAsync(plain, steamId))).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal(registered.User.Id, viaSteam.Auth!.User.Id);
    }

    [Fact]
    public async Task Steam_assertion_that_steam_does_not_confirm_is_a_provider_error()
    {
        using var client = Client();
        var (state, _, authorize) = await SteamStartAsync(client);
        var assertion = SteamAssertion(authorize, state, "76561198000000004");
        _steam.ValidNonces.Clear();

        var callback = await client.GetAsync(QueryHelpers.AddQueryString("/api/v1/auth/external/steam/callback", assertion), Ct);
        Assert.Equal("/auth/external/done?error=providerError", callback.Headers.Location!.ToString());
    }

    public static TheoryData<string, string?> ForgedSteamAssertions => new()
    {
        { "openid.claimed_id", "https://evil.example/openid/id/76561198000000005" },
        { "openid.claimed_id", "https://steamcommunity.com/openid/id/7656119800000000" },
        { "openid.claimed_id", "https://steamcommunity.com/openid/id/76561198000000005/extra" },
        { "openid.identity", "https://steamcommunity.com/openid/id/76561198000000006" },
        { "openid.op_endpoint", "https://evil.example/openid/login" },
        { "openid.return_to", "https://evil.example/api/v1/auth/external/steam/callback?state=x" },
        { "openid.signed", "signed,op_endpoint,return_to,response_nonce" },
        { "openid.ns", null },
        { "openid.mode", "setup_needed" },
    };

    [Theory]
    [MemberData(nameof(ForgedSteamAssertions))]
    public async Task Steam_forged_or_mismatching_assertions_are_provider_errors(string field, string? value)
    {
        using var client = Client();
        var (_, location) = await SteamCallbackAsync(
            client, "76561198000000005", overrides: new Dictionary<string, string?> { [field] = value });
        Assert.Equal("/auth/external/done?error=providerError", location);
    }

    [Fact]
    public async Task Steam_assertion_for_another_host_is_refused_even_when_the_request_host_matches()
    {
        // The attack: an assertion Steam issued for evil.example (valid, nonce known to the stub) replayed here with
        // Host: evil.example. The expected return_to comes from config, so it can't match.
        using var client = Client();
        var (state, _, authorize) = await SteamStartAsync(client);
        var assertion = SteamAssertion(authorize, state, "76561198000000010", new Dictionary<string, string?>
        {
            ["openid.return_to"] = $"https://evil.example/api/v1/auth/external/steam/callback?state={state}",
        });

        using var request = new HttpRequestMessage(
            HttpMethod.Get, QueryHelpers.AddQueryString("/api/v1/auth/external/steam/callback", assertion));
        request.Headers.Host = "evil.example";
        request.Headers.Add("X-Forwarded-Proto", "https");
        var callback = await client.SendAsync(request, Ct);
        Assert.Equal("/auth/external/done?error=providerError", callback.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Steam_verification_that_fails_or_times_out_is_a_provider_error()
    {
        using var client = Client();
        _steam.VerificationStatus = HttpStatusCode.InternalServerError;
        var (_, serverError) = await SteamCallbackAsync(client, "76561198000000011");
        Assert.Equal("/auth/external/done?error=providerError", serverError);

        _steam.VerificationStatus = null;
        _steam.VerificationTimesOut = true;
        var (_, timedOut) = await SteamCallbackAsync(client, "76561198000000011");
        Assert.Equal("/auth/external/done?error=providerError", timedOut);
    }

    [Fact]
    public async Task Steam_return_to_of_another_flow_is_refused()
    {
        using var client = Client();
        var (_, _, otherAuthorize) = await SteamStartAsync(client);
        var otherReturnTo = System.Web.HttpUtility.ParseQueryString(otherAuthorize.Query)["openid.return_to"]!;

        // Valid state of this flow, but an assertion Steam issued for another flow's return_to.
        var (_, location) = await SteamCallbackAsync(
            client, "76561198000000007", overrides: new Dictionary<string, string?> { ["openid.return_to"] = otherReturnTo });
        Assert.Equal("/auth/external/done?error=providerError", location);
    }

    [Fact]
    public async Task Steam_cancel_is_reported_as_cancelled()
    {
        using var client = Client();
        var (state, _, _) = await SteamStartAsync(client);
        var callback = await client.GetAsync(
            QueryHelpers.AddQueryString("/api/v1/auth/external/steam/callback", new Dictionary<string, string?>
            {
                ["state"] = state,
                ["openid.ns"] = "http://specs.openid.net/auth/2.0",
                ["openid.mode"] = "cancel",
            }), Ct);
        Assert.Equal("/auth/external/done?error=cancelled", callback.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Steam_callback_with_an_unknown_state_is_an_invalid_state()
    {
        using var client = Client();
        var (_, _, authorize) = await SteamStartAsync(client);
        var callback = await client.GetAsync(
            QueryHelpers.AddQueryString("/api/v1/auth/external/steam/callback", SteamAssertion(authorize, "bogus", "76561198000000008")), Ct);
        Assert.Equal("/auth/external/done?error=invalidState", callback.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Parallel_unlinks_never_remove_the_last_login_method()
    {
        // A password-less account with Discord and Steam linked: two parallel unlinks must leave exactly one link.
        _discord.Users["twin"] = new("1900", "Twin", "twin");
        _steam.Personas["76561198000000009"] = "Twin";
        var auth = await SignUpAsync("twin", Unique("twin-"));
        using var authed = Client(auth.AccessToken);
        var linkCode = await SteamCodeAsync(authed, "76561198000000009", intent: "link");
        Assert.Equal("linked", (await (await CompleteAsync(authed, linkCode)).ReadStrictAsync<ExternalCompleteResponse>(Ct)).Status);

        // Both requests have read "two links" before either deletes (the gate lines them up); only serialised
        // unlinks still get the right answer.
        _linkReads.Arm();
        var responses = await Task.WhenAll(
            authed.DeleteAsync("/api/v1/auth/external/links/discord", Ct),
            authed.DeleteAsync("/api/v1/auth/external/links/steam", Ct));
        _linkReads.Disarm();

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.NoContent);
        await AssertErrorAsync(responses.Single(r => r.StatusCode != HttpStatusCode.NoContent), HttpStatusCode.Conflict, "lastLoginMethod");
        var links = await (await authed.GetAsync("/api/v1/auth/external/links", Ct)).ReadStrictAsync<ExternalLinksResponse>(Ct);
        Assert.Single(links.Links);
    }
}
