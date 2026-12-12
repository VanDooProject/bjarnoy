using System.Text;
using Microsoft.Playwright;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Records every <c>/api</c> request a page makes, for a failure message: when it started, when its response
/// arrived (and with which status), when it finished or failed — or that it never did. Diagnostics only, never
/// asserted on. Added for the construction card that once stayed up 45 s after its last building stood (CI run
/// 48989661716): the card only clears when a settlement poll answer is applied, so the next occurrence has to show
/// whether that poll was never sent, never answered, or answered with the old queue.
/// </summary>
public sealed class PageApiRequests
{
    private sealed class Entry(string method, string url, DateTimeOffset startedAt)
    {
        public string Method { get; } = method;
        public string Url { get; } = url;
        public DateTimeOffset StartedAt { get; } = startedAt;
        public int? Status { get; set; }
        public DateTimeOffset? RespondedAt { get; set; }
        public DateTimeOffset? FinishedAt { get; set; }
        public string? Failure { get; set; }
    }

    private readonly object gate = new();
    private readonly List<Entry> entries = [];
    private readonly Dictionary<IRequest, Entry> byRequest = [];

    private PageApiRequests(IPage page)
    {
        page.Request += (_, request) =>
        {
            if (!IsApi(request.Url)) return;
            lock (gate)
            {
                var entry = new Entry(request.Method, request.Url, DateTimeOffset.UtcNow);
                entries.Add(entry);
                byRequest[request] = entry;
            }
        };
        page.Response += (_, response) => Update(response.Request, e =>
        {
            e.Status = response.Status;
            e.RespondedAt = DateTimeOffset.UtcNow;
        });
        page.RequestFinished += (_, request) => Update(request, e => e.FinishedAt = DateTimeOffset.UtcNow);
        page.RequestFailed += (_, request) => Update(request, e =>
        {
            e.FinishedAt = DateTimeOffset.UtcNow;
            e.Failure = request.Failure ?? "failed";
        });
    }

    /// <summary>Starts recording <paramref name="page"/>'s <c>/api</c> requests. Call right after creating the page.</summary>
    public static PageApiRequests Record(IPage page) => new(page);

    private static bool IsApi(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.AbsolutePath.StartsWith("/api/", StringComparison.Ordinal);

    private void Update(IRequest request, Action<Entry> update)
    {
        lock (gate)
        {
            if (!byRequest.TryGetValue(request, out var entry)) return;
            update(entry);
            if (entry.FinishedAt is not null) byRequest.Remove(request);
        }
    }

    /// <summary>
    /// The last <paramref name="count"/> requests, oldest first, plus every request still unfinished before them,
    /// one per line. Times are UTC wall clock in ms since the epoch (comparable with the page's <c>Date.now()</c>)
    /// and how long ago that was.
    /// </summary>
    public string Describe(int count = 40)
    {
        var now = DateTimeOffset.UtcNow;
        List<Entry> shown;
        int total;
        lock (gate)
        {
            total = entries.Count;
            var recent = entries.Skip(Math.Max(0, entries.Count - count));
            var olderPending = entries.Take(Math.Max(0, entries.Count - count)).Where(e => e.FinishedAt is null);
            shown = [.. olderPending.Concat(recent)];
        }

        var pending = shown.Count(e => e.FinishedAt is null);
        var text = new StringBuilder($"{total} /api request(s) in all, {pending} of those below still unfinished; showing {shown.Count}:");
        foreach (var e in shown)
        {
            text.Append($"\n  {e.Method} {PathAndQuery(e.Url)} started {Stamp(e.StartedAt, now)}");
            text.Append(e.RespondedAt is { } respondedAt
                ? $", response {e.Status} after {(respondedAt - e.StartedAt).TotalMilliseconds:0} ms"
                : ", no response");
            if (e.Failure is not null) text.Append($", FAILED ({e.Failure})");
            else if (e.FinishedAt is { } finishedAt) text.Append($", finished after {(finishedAt - e.StartedAt).TotalMilliseconds:0} ms");
            else text.Append(" — STILL PENDING");
        }
        return text.ToString();
    }

    private static string PathAndQuery(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.PathAndQuery : url;

    private static string Stamp(DateTimeOffset at, DateTimeOffset now) =>
        $"{at.ToUnixTimeMilliseconds()} ({(now - at).TotalSeconds:0.0} s ago)";
}
