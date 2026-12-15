using Bjarnoy.Infrastructure.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Bjarnoy.Api.Hosting;

/// <summary>
/// The one active poll in an otherwise lazy backend (see docs/tech/backend.md,
/// "Everything is lazy"): scans for worlds whose <c>EndbossAt</c> or <c>MidgameAt</c>
/// has come and fires it, because nothing else ever reads every world unprompted, and a
/// world nobody happens to look at would otherwise never trigger.
/// </summary>
/// <remarks>
/// The scans themselves live in <see cref="WorldService.TriggerDueEndbossesAsync"/>
/// <see cref="WorldService.TriggerDueMidgamesAsync"/> and <see cref="WorldService.AdvanceBifrostAsync"/> (auroras and waking circles) so they can be tested (and driven from an integration test) without waiting on
/// this timer; this class is only the loop around it.
/// </remarks>
public sealed class WorldPhaseTriggerHostedService(
    IServiceScopeFactory scopeFactory,
    ILogger<WorldPhaseTriggerHostedService> logger) : BackgroundService
{
    /// <summary>How often the poll runs. Cheap enough to run this often: a no-op scan is one indexed query.</summary>
    public static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(30);

    private readonly IServiceScopeFactory _scopeFactory = scopeFactory;
    private readonly ILogger<WorldPhaseTriggerHostedService> _logger = logger;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(PollInterval);

        // Waits for the first tick before the first poll, deliberately: a
        // hosted service starts as soon as the host does, which in tests is
        // before the migrator has created the schema (see
        // ApiFixture.InitializeAsync) — a poll that ran immediately
        // would hit "no such table: worlds" every time.
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
        {
            try
            {
                await using var scope = _scopeFactory.CreateAsyncScope();
                var worlds = scope.ServiceProvider.GetRequiredService<WorldService>();
                await worlds.TriggerDueEndbossesAsync(stoppingToken).ConfigureAwait(false);
                await worlds.TriggerDueMidgamesAsync(stoppingToken).ConfigureAwait(false);
                await worlds.AdvanceBifrostAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // One bad poll (a transient DB hiccup) must not stop the loop —
                // the next tick tries again.
                _logger.LogError(ex, "Endboss/midgame/Bifröst poll failed; will retry next tick.");
            }
        }
    }
}
