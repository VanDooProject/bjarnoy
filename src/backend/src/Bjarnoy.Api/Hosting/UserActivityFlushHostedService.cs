using Bjarnoy.Infrastructure.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Api.Hosting;

/// <summary>
/// Writes the in-memory user activity (<see cref="UserActivityBuffer"/>) to the
/// database once per <see cref="UserActivityOptions.FlushInterval"/>, and once
/// more on graceful shutdown so a clean stop loses nothing.
/// </summary>
/// <remarks>
/// The writing itself lives in <see cref="UserActivityFlusher"/> so tests can
/// drive it directly; this class is only the loop around it.
/// </remarks>
public sealed class UserActivityFlushHostedService(
    IServiceScopeFactory scopeFactory,
    IOptions<UserActivityOptions> options,
    ILogger<UserActivityFlushHostedService> logger) : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory = scopeFactory;
    private readonly UserActivityOptions _options = options.Value;
    private readonly ILogger<UserActivityFlushHostedService> _logger = logger;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(_options.FlushInterval);

        // Waits for the first tick before the first flush: the host starts before the migrator has created the schema.
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
        {
            await FlushOnceAsync(stoppingToken).ConfigureAwait(false);
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken).ConfigureAwait(false);
        await FlushOnceAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task FlushOnceAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var scope = _scopeFactory.CreateAsyncScope();
            var flusher = scope.ServiceProvider.GetRequiredService<UserActivityFlusher>();
            await flusher.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The flusher already handles write failures; this guards scope/DI faults so the loop survives.
            _logger.LogError(ex, "User activity flush failed; will retry next tick.");
        }
        catch (OperationCanceledException)
        {
            // Shutting down; the entries stay in the buffer.
        }
    }
}
