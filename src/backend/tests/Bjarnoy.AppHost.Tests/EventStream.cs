using System.Net.Http.Headers;
using Aspire.Hosting;
using Aspire.Hosting.Testing;

namespace Bjarnoy.AppHost.Tests;

/// <summary>One open <c>GET /worlds/{id}/events</c> stream on a raw client, collecting the event names it receives.</summary>
internal sealed class EventStream : IDisposable
{
    private readonly HttpClient _client;
    private readonly HttpResponseMessage _response;
    private readonly StreamReader _reader;
    private readonly HashSet<string> _seen = [];
    private readonly List<string> _timeline = [];
    private readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();
    private readonly Task _pump;
    private readonly CancellationTokenSource _stop = new();

    private EventStream(HttpClient client, HttpResponseMessage response, StreamReader reader)
    {
        _client = client;
        _response = response;
        _reader = reader;
        _pump = Task.Run(PumpAsync);
    }

    public static async Task<EventStream> OpenAsync(
        DistributedApplication app, Guid worldId, HttpRequestHeaders headers, CancellationToken cancellationToken)
    {
        // A separate client with no timeout: the stream is meant to stay open.
        var client = app.CreateHttpClient("api");
        client.Timeout = Timeout.InfiniteTimeSpan;
        var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/worlds/{worldId}/events");
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
        request.Headers.Authorization = headers.Authorization;
        if (headers.TryGetValues("X-Owner-Id", out var owner))
        {
            request.Headers.Add("X-Owner-Id", owner);
        }

        var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        response.EnsureSuccessStatusCode();
        var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellationToken));
        return new EventStream(client, response, reader);
    }

    private async Task PumpAsync()
    {
        try
        {
            while (await _reader.ReadLineAsync(_stop.Token) is { } line)
            {
                if (line.StartsWith("event:", StringComparison.Ordinal))
                {
                    lock (_seen)
                    {
                        _seen.Add(line["event:".Length..].Trim());
                        _timeline.Add($"{_clock.Elapsed.TotalSeconds:0.0}s {line["event:".Length..].Trim()}");
                    }
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (IOException)
        {
        }
    }

    private string[] Timeline()
    {
        lock (_seen)
        {
            return [.. _timeline];
        }
    }

    /// <summary>Forgets what the stream has named so far.</summary>
    public void Clear()
    {
        lock (_seen)
        {
            _seen.Clear();
        }
    }

    /// <summary>Waits until every named event has arrived on this stream at least once.</summary>
    public async Task WaitForAsync(string[] names, TimeSpan timeout, CancellationToken cancellationToken)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(timeout);
        while (true)
        {
            string[] snapshot;
            lock (_seen)
            {
                snapshot = [.. _seen];
            }

            if (names.All(snapshot.Contains))
            {
                return;
            }

            try
            {
                await Task.Delay(200, limit.Token);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                Assert.Fail($"Within {timeout.TotalSeconds:0} s the stream named [{string.Join(", ", snapshot)}], missing [{string.Join(", ", names.Except(snapshot))}]. Timeline at {_clock.Elapsed.TotalSeconds:0.0}s: {string.Join("; ", Timeline())}.");
            }
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _response.Dispose();
        _client.Dispose();
        _stop.Dispose();
    }
}
