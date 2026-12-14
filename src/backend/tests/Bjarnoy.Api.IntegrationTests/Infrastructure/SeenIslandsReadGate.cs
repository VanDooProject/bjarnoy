using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Test-only interceptor that holds the "which islands has this realm seen" read (the one that selects the islands' fog chunks)
/// until the test releases it, so a test can show what the push stream does while that check is still running. Dormant until
/// <see cref="Arm"/>.
/// </summary>
public sealed class SeenIslandsReadGate : DbCommandInterceptor
{
    private readonly Lock _lock = new();
    private TaskCompletionSource? _release;
    private TaskCompletionSource? _reached;

    /// <summary>Holds the next seen-islands reads until <see cref="Release"/>.</summary>
    public void Arm()
    {
        lock (_lock)
        {
            _release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        }
    }

    /// <summary>Completes once a read is being held.</summary>
    public Task Reached
    {
        get
        {
            lock (_lock)
            {
                return _reached?.Task ?? Task.CompletedTask;
            }
        }
    }

    public void Release()
    {
        lock (_lock)
        {
            _release?.TrySetResult();
            _release = null;
        }
    }

    public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        TaskCompletionSource? release;
        TaskCompletionSource? reached;
        lock (_lock)
        {
            release = _release;
            reached = _reached;
        }

        if (release is not null && command.CommandText.Contains("FogChunks", StringComparison.Ordinal))
        {
            reached!.TrySetResult();
            await release.Task.WaitAsync(cancellationToken);
        }

        return result;
    }
}
