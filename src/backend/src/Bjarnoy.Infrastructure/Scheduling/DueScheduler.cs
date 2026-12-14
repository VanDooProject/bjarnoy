using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// The loop around a <see cref="DueEngine{TSource}"/>: iterate, sleep until the next item is due, the sleep limit passes or an
/// event nudges, iterate again. All the logic lives in the engine (and the source's scoped services) so a test can drive it
/// without waiting on this loop.
/// </summary>
public sealed class DueScheduler<TSource>(
    DueEngine<TSource> engine,
    TimeProvider time,
    IOptions<DueSchedulerOptions> options,
    ILogger<DueScheduler<TSource>> logger) : BackgroundService
    where TSource : class, IDueSource
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var cap = options.Value.WakeCap;
        var delay = TimeSpan.Zero;
        var reason = DueWakeReason.Cap;

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var wake = await WaitAsync(delay, reason, stoppingToken).ConfigureAwait(false);
                SchedulingMetrics.Woke(engine.Name, wake);

                // The first pass runs at once; if the schema is not there yet (the host starts before a test's migrator ran) it
                // fails like any other pass and the next one tries again.
                var iteration = await engine.IterateAsync(stoppingToken).ConfigureAwait(false);
                delay = iteration.Delay;
                reason = iteration.Reason;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Due scheduler {Scheduler} failed; will retry.", engine.Name);
                delay = cap;
                reason = DueWakeReason.Cap;
            }
        }
    }

    /// <summary>Sleeps for <paramref name="delay"/> or until an event nudges, whichever comes first.</summary>
    private async Task<DueWakeReason> WaitAsync(TimeSpan delay, DueWakeReason reasonForDelay, CancellationToken stoppingToken)
    {
        if (delay <= TimeSpan.Zero)
        {
            return reasonForDelay;
        }

        using var waiting = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        var nudge = engine.Nudges.WaitAsync(waiting.Token);
        var timer = Task.Delay(delay, time, waiting.Token);
        var first = await Task.WhenAny(nudge, timer).ConfigureAwait(false);
        await waiting.CancelAsync().ConfigureAwait(false);
        stoppingToken.ThrowIfCancellationRequested();

        // The loser was cancelled; its outcome is of no interest.
        _ = nudge.ContinueWith(static t => _ = t.Exception, TaskScheduler.Default);
        _ = timer.ContinueWith(static t => _ = t.Exception, TaskScheduler.Default);
        return ReferenceEquals(first, nudge) ? DueWakeReason.Nudge : reasonForDelay;
    }
}
