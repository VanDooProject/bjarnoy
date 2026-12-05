namespace Bjarnoy.Api.Auth.External;

/// <summary>What every provider's <see cref="HttpClient"/> shares.</summary>
public static class ExternalLoginHttp
{
    /// <summary>Per call; the client default of 100 s could hold one callback for minutes (a provider makes up to two calls).</summary>
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    /// <summary>The provider could not be reached or timed out. A cancelled request (the caller went away) is not a provider failure.</summary>
    public static bool IsProviderFailure(Exception exception, CancellationToken cancellationToken) =>
        exception is HttpRequestException
        || (exception is TaskCanceledException && !cancellationToken.IsCancellationRequested);
}
