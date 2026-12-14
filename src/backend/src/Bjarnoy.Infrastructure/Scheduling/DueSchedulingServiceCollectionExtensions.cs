using Bjarnoy.Infrastructure.Push;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Scheduling;

public static class DueSchedulingServiceCollectionExtensions
{
    /// <summary>
    /// Registers the settlement due scheduler: its source and service always (tests call the service), the hosted loop only while
    /// <c>DueSchedulers:Enabled</c> is not false. Needs the services of the settlement, trade and camp code, and the game database.
    /// </summary>
    public static IServiceCollection AddSettlementDueScheduler(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<DueSchedulerOptions>().Bind(configuration.GetSection(DueSchedulerOptions.SectionName));
        services.TryAddScoped<IDueWorlds, DatabaseDueWorlds>();
        services.AddDueScheduler<SettlementDueSource>("settlement", configuration, SettlementDueSource.Nudges);
        services.AddScoped<SettlementDueService>();
        return services;
    }

    /// <summary>
    /// Registers the army due scheduler next to the settlement one (same options, same loop class, its own engine and metrics tag): its
    /// source and service always, the hosted loop only while <c>DueSchedulers:Enabled</c> is not false. Needs the army, camp and ambush
    /// services and the game database.
    /// </summary>
    public static IServiceCollection AddArmyDueScheduler(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<DueSchedulerOptions>().Bind(configuration.GetSection(DueSchedulerOptions.SectionName));
        services.TryAddScoped<IDueWorlds, DatabaseDueWorlds>();
        services.TryAddSingleton<ArmyDueCache>();
        services.TryAddSingleton<SightIndex>();
        services.AddScoped<SightScanner>();
        services.AddDueScheduler<ArmyDueSource>("army", configuration, ArmyDueSource.Nudges, ArmyDueSource.NudgesWholeWorld);
        services.AddScoped<ArmyDueService>();
        return services;
    }

    /// <summary>One due scheduler for <typeparamref name="TSource"/>, tagged <paramref name="name"/> in the metrics.</summary>
    public static IServiceCollection AddDueScheduler<TSource>(this IServiceCollection services, string name, IConfiguration configuration, Func<PushKind, bool>? nudgeKinds = null, Func<PushKind, bool>? wholeWorldKinds = null)
        where TSource : class, IDueSource
    {
        services.AddScoped<TSource>();
        services.AddSingleton(provider => new DueEngine<TSource>(
            provider.GetRequiredService<IServiceScopeFactory>(),
            provider.GetRequiredService<DueNudges>(),
            provider.GetService<TimeProvider>() ?? TimeProvider.System,
            provider.GetRequiredService<IOptions<DueSchedulerOptions>>(),
            provider.GetRequiredService<ILogger<DueEngine<TSource>>>(),
            name,
            nudgeKinds,
            wholeWorldKinds));

        if (configuration.GetValue($"{DueSchedulerOptions.SectionName}:Enabled", true))
        {
            services.AddHostedService<DueScheduler<TSource>>();
        }

        return services;
    }
}
