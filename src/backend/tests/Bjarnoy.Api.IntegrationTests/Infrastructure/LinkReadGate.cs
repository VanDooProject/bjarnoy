using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Test-only interceptor that lines up two requests right after each has read the account's external logins: the
/// first reader waits (up to <see cref="Wait"/>) for the second before continuing. Code that reads and then deletes
/// without serialising the two requests sees both links and removes both; code that serialises them lets the first
/// finish alone (the wait just times out). Dormant until <see cref="Arm"/>.
/// </summary>
public sealed class LinkReadGate : DbCommandInterceptor
{
    public static readonly TimeSpan Wait = TimeSpan.FromSeconds(2);

    private readonly object _lock = new();
    private TaskCompletionSource? _second;
    private int _arrived;

    public void Arm()
    {
        lock (_lock)
        {
            _second = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _arrived = 0;
        }
    }

    public void Disarm()
    {
        lock (_lock)
        {
            _second = null;
        }
    }

    public override async ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
    {
        if (!command.CommandText.Contains("user_external_logins", StringComparison.Ordinal)
            || !command.CommandText.TrimStart().StartsWith("SELECT", StringComparison.Ordinal))
        {
            return result;
        }

        TaskCompletionSource? gate;
        int position;
        lock (_lock)
        {
            gate = _second;
            position = gate is null ? 0 : ++_arrived;
        }

        switch (position)
        {
            case 1:
                await Task.WhenAny(gate!.Task, Task.Delay(Wait, cancellationToken));
                break;
            case 2:
                gate!.TrySetResult();
                break;
        }

        return result;
    }
}
