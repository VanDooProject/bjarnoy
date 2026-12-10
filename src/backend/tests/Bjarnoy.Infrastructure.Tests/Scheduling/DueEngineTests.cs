using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;

namespace Bjarnoy.Infrastructure.Tests.Scheduling;

/// <summary>The generic due scheduler: what it sleeps for, what it skips and how it backs off, with a fake source and a fake clock.</summary>
public sealed class DueEngineTests
{
    private static readonly Guid World = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class FakeSource : IDueSource
    {
        public ConcurrentDictionary<string, DueItem> Db { get; } = new();

        public List<(Guid World, string? Owner)> Scans { get; } = [];

        public List<string> Processed { get; } = [];

        public Func<DueItem, Exception?> Fault { get; set; } = _ => null;

        public Exception? ScanFault { get; set; }

        /// <summary>Keeps an item after it was "settled": the predictor and the settle disagree.</summary>
        public bool KeepAfterProcess { get; set; }

        /// <summary>Runs inside every scan: a scan takes time, and the clock moves on while it runs.</summary>
        public Action? OnScan { get; set; }

        /// <summary>The <c>gameNow</c> every scan was given.</summary>
        public List<DateTimeOffset> ScanNows { get; } = [];

        public Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId, DateTimeOffset gameNow, CancellationToken cancellationToken)
        {
            Scans.Add((worldId, ownerId));
            ScanNows.Add(gameNow);
            OnScan?.Invoke();
            if (ScanFault is { } fault)
            {
                throw fault;
            }

            IReadOnlyList<DueItem> items = [.. Db.Values.Where(i => ownerId is null || i.OwnerId == ownerId)];
            return Task.FromResult(items);
        }

        public Task<DueOutcome> ProcessAsync(Guid worldId, DueItem item, DateTimeOffset gameNow, CancellationToken cancellationToken)
        {
            Processed.Add(item.Id);
            if (Fault(item) is { } fault)
            {
                throw fault;
            }

            if (!KeepAfterProcess)
            {
                Db.TryRemove(item.Id, out _);
            }

            return Task.FromResult(new DueOutcome(true));
        }
    }

    private sealed class FakeWorlds(GameClock clock) : IDueWorlds
    {
        public GameClock Clock { get; set; } = clock;

        public Task<IReadOnlyList<DueWorld>> ListAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<DueWorld>>([new DueWorld(World, Clock)]);
    }

    private sealed class Rig
    {
        public FakeTimeProvider Time { get; } = new(new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero));

        public FakeSource Source { get; } = new();

        public FakeWorlds Worlds { get; } = new(GameClock.Running);

        public DueNudges Nudges { get; } = new();

        public string Name { get; } = $"fake-{Guid.NewGuid():N}";

        public DueSchedulerOptions Options { get; } = new();

        public DueEngine<FakeSource> Engine { get; }

        public Rig(Func<PushKind, bool>? nudgeKinds = null)
        {
            var services = new ServiceCollection();
            services.AddSingleton(Source);
            services.AddSingleton<IDueWorlds>(Worlds);
            var provider = services.BuildServiceProvider();
            Engine = new DueEngine<FakeSource>(
                provider.GetRequiredService<IServiceScopeFactory>(), Nudges, Time, Microsoft.Extensions.Options.Options.Create(Options),
                NullLogger<DueEngine<FakeSource>>.Instance, Name, nudgeKinds);
        }

        public DueItem Add(string kind, string key, TimeSpan fromNow, string? owner = "a")
        {
            var item = new DueItem(kind, key, Worlds.Clock.ToGameTime(Time.GetUtcNow()) + fromNow, owner, Guid.CreateVersion7());
            Source.Db[item.Id] = item;
            return item;
        }
    }

    [Fact]
    public async Task It_sleeps_until_the_next_item_is_due_and_never_longer_than_the_cap()
    {
        var rig = new Rig();
        rig.Add("build", "soon", TimeSpan.FromSeconds(12));
        rig.Add("build", "later", TimeSpan.FromHours(3));

        var first = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(TimeSpan.FromSeconds(12), first.Delay);
        Assert.Equal(DueWakeReason.Due, first.Reason);
        Assert.Empty(rig.Source.Processed);

        rig.Time.Advance(TimeSpan.FromSeconds(12));
        var second = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:soon"], rig.Source.Processed);
        Assert.Equal(1, second.Processed);

        // Only the item three hours out is left: the sleep is capped, and says why.
        Assert.Equal(rig.Options.WakeCap, second.Delay);
        Assert.Equal(DueWakeReason.Cap, second.Reason);
    }

    [Fact]
    public async Task A_scan_is_given_the_instant_the_pass_settled_up_to_not_the_clock_at_the_end_of_the_scan()
    {
        var rig = new Rig();
        var passStartedAt = rig.Worlds.Clock.ToGameTime(rig.Time.GetUtcNow());
        rig.Source.OnScan = () => rig.Time.Advance(TimeSpan.FromMinutes(5));

        await rig.Engine.IterateAsync(Ct);

        Assert.NotEmpty(rig.Source.ScanNows);
        Assert.All(rig.Source.ScanNows, now => Assert.Equal(passStartedAt, now));
    }

    [Fact]
    public async Task A_nudge_rescans_the_owner_and_a_world_nudge_rescans_the_world()
    {
        var rig = new Rig();
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)null)], rig.Source.Scans);

        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        rig.Nudges.Notify(new PushEvent(World, "b", PushKind.Trade));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)"a"), (World, (string?)"b")], rig.Source.Scans.Skip(1).OrderBy(s => s.Owner));

        rig.Source.Scans.Clear();
        rig.Time.Advance(rig.Options.NudgeScanInterval);
        rig.Nudges.Notify(new PushEvent(World, null, PushKind.Camps));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)null)], rig.Source.Scans);
    }

    [Fact]
    public async Task Nudged_full_scans_run_at_most_once_per_interval_and_the_held_back_one_runs_when_it_has_passed()
    {
        var rig = new Rig();
        await rig.Engine.IterateAsync(Ct);
        rig.Source.Scans.Clear();

        rig.Time.Advance(TimeSpan.FromSeconds(3));
        rig.Nudges.Notify(new PushEvent(World, null, PushKind.Camps));
        var held = await rig.Engine.IterateAsync(Ct);
        Assert.Empty(rig.Source.Scans);
        Assert.Equal(rig.Options.NudgeScanInterval - TimeSpan.FromSeconds(3), held.Delay);

        // More nudges while it is held back fold into the same one.
        rig.Nudges.Notify(new PushEvent(World, null, PushKind.Trade));
        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Resync));
        await rig.Engine.IterateAsync(Ct);
        Assert.Empty(rig.Source.Scans);

        rig.Time.Advance(held.Delay);
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)null)], rig.Source.Scans);

        rig.Time.Advance(rig.Options.NudgeScanInterval);
        await rig.Engine.IterateAsync(Ct);
        Assert.Single(rig.Source.Scans);
    }

    [Fact]
    public async Task A_scheduler_only_hears_of_the_kinds_it_accepts()
    {
        var rig = new Rig(nudgeKinds: kind => kind != PushKind.Armies);
        await rig.Engine.IterateAsync(Ct);
        rig.Source.Scans.Clear();

        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Armies));
        await rig.Engine.IterateAsync(Ct);
        Assert.Empty(rig.Source.Scans);

        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)"a")], rig.Source.Scans);
    }

    [Fact]
    public async Task A_new_item_found_by_an_owner_rescan_is_scheduled_without_waiting_for_the_reconcile_scan()
    {
        var rig = new Rig();
        await rig.Engine.IterateAsync(Ct);

        rig.Add("build", "fresh", TimeSpan.FromSeconds(5));
        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));

        var iteration = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(TimeSpan.FromSeconds(5), iteration.Delay);
    }

    [Fact]
    public async Task The_whole_world_is_rebuilt_from_the_database_every_ten_minutes()
    {
        var rig = new Rig();
        await rig.Engine.IterateAsync(Ct);
        rig.Source.Scans.Clear();

        rig.Time.Advance(TimeSpan.FromMinutes(9));
        await rig.Engine.IterateAsync(Ct);
        Assert.Empty(rig.Source.Scans);

        rig.Time.Advance(TimeSpan.FromMinutes(1));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)null)], rig.Source.Scans);
    }

    [Fact]
    public async Task An_item_that_only_the_index_knows_is_settled_before_a_reconcile_scan_replaces_the_index()
    {
        var rig = new Rig();
        rig.Add("camp", "1,2", TimeSpan.FromMinutes(10), owner: null);
        await rig.Engine.IterateAsync(Ct);

        // A camp's next step is stored nowhere: the next scan cannot find it again.
        rig.Source.Db.Clear();
        rig.Time.Advance(TimeSpan.FromMinutes(10));
        await rig.Engine.IterateAsync(Ct);

        Assert.Equal(["camp:1,2"], rig.Source.Processed);
    }

    [Fact]
    public async Task A_paused_world_is_skipped_and_caught_up_on_resume_while_a_locked_one_runs()
    {
        var rig = new Rig();
        rig.Add("build", "due", TimeSpan.FromMinutes(1));
        var wall = rig.Time.GetUtcNow();

        rig.Worlds.Clock = GameClock.Running.Pause(wall);
        rig.Time.Advance(TimeSpan.FromHours(1));
        await rig.Engine.IterateAsync(Ct);
        Assert.Empty(rig.Source.Scans);
        Assert.Empty(rig.Source.Processed);

        // Resumed: the hour of the freeze is not game time, so the item (due one minute into the game) is still a minute off...
        rig.Worlds.Clock = rig.Worlds.Clock.TransitionTo(WorldRunState.Running, rig.Time.GetUtcNow());
        var item = rig.Source.Db.Values.Single();
        rig.Source.Db[item.Id] = item with { DueAt = rig.Worlds.Clock.ToGameTime(rig.Time.GetUtcNow()).AddMinutes(-1) };
        rig.Nudges.Notify(new PushEvent(World, null, PushKind.Resync));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:due"], rig.Source.Processed);

        // ...and a locked world still completes its work.
        rig.Source.Processed.Clear();
        rig.Worlds.Clock = rig.Worlds.Clock.TransitionTo(WorldRunState.Locked, rig.Time.GetUtcNow());
        rig.Add("build", "locked", TimeSpan.FromSeconds(-1));
        rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:locked"], rig.Source.Processed);
    }

    [Fact]
    public async Task Overdue_items_are_caught_up_in_due_order_and_a_pass_stops_at_the_cap()
    {
        var rig = new Rig();
        rig.Options.MaxItemsPerWorld = 3;
        rig.Add("train", "c", TimeSpan.FromMinutes(-1));
        rig.Add("build", "b", TimeSpan.FromMinutes(-5));
        rig.Add("build", "a", TimeSpan.FromMinutes(-9));
        rig.Add("feast", "d", TimeSpan.FromMinutes(-1));

        var first = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:a", "build:b", "feast:d"], rig.Source.Processed);
        Assert.Equal(TimeSpan.Zero, first.Delay);

        var second = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:a", "build:b", "feast:d", "train:c"], rig.Source.Processed);
        Assert.Equal(1, second.Processed);
    }

    [Fact]
    public async Task An_item_that_throws_does_not_stop_the_others_and_is_retried_after_a_backoff_that_doubles()
    {
        var rig = new Rig();
        rig.Add("build", "bad", TimeSpan.FromSeconds(-10));
        rig.Add("build", "good", TimeSpan.FromSeconds(-5));
        rig.Source.Fault = i => i.Key == "bad" ? new InvalidOperationException("boom") : null;

        var first = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(["build:bad", "build:good"], rig.Source.Processed);
        Assert.Equal(1, first.Processed);
        Assert.Equal(rig.Options.MinBackoff, first.Delay);

        rig.Time.Advance(TimeSpan.FromSeconds(4));
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal(2, rig.Source.Processed.Count);

        rig.Time.Advance(TimeSpan.FromSeconds(1));
        var third = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(3, rig.Source.Processed.Count);
        Assert.Equal(TimeSpan.FromSeconds(10), third.Delay);
    }

    [Fact]
    public async Task The_backoff_doubles_from_five_seconds_and_stops_at_five_minutes()
    {
        var rig = new Rig();
        rig.Add("build", "bad", TimeSpan.FromSeconds(-10));
        rig.Source.Fault = _ => new InvalidOperationException("boom");

        // Step the clock in small pieces and note when the item was tried.
        var attempts = new List<DateTimeOffset>();
        for (var second = 0; second < 1500; second++)
        {
            var before = rig.Source.Processed.Count;
            await rig.Engine.IterateAsync(Ct);
            if (rig.Source.Processed.Count > before)
            {
                attempts.Add(rig.Time.GetUtcNow());
            }

            rig.Time.Advance(TimeSpan.FromSeconds(1));
        }

        var gaps = attempts.Zip(attempts.Skip(1), (a, b) => (b - a).TotalSeconds).ToList();
        Assert.Equal([5d, 10, 20, 40, 80, 160, 300, 300], gaps.Take(8));
    }

    [Fact]
    public async Task A_lost_write_race_is_counted_as_a_conflict_and_retried_later()
    {
        var rig = new Rig();
        rig.Add("build", "raced", TimeSpan.FromSeconds(-1));
        rig.Source.Fault = _ => new ConcurrentUpdateException(3, new InvalidOperationException("race"));

        using var metrics = new MetricsRecorder(rig.Name);
        var iteration = await rig.Engine.IterateAsync(Ct);

        Assert.Equal(1, metrics.Count("bjarnoy.due.conflicts"));
        Assert.Equal(0, metrics.Count("bjarnoy.due.failures"));
        Assert.Equal(rig.Options.MinBackoff, iteration.Delay);
    }

    [Fact]
    public async Task A_cancellation_that_is_not_a_shutdown_is_isolated_to_its_item_and_backs_off()
    {
        var rig = new Rig();
        rig.Add("build", "a", TimeSpan.FromSeconds(-3));
        rig.Add("build", "cancelled", TimeSpan.FromSeconds(-2));
        rig.Add("build", "z", TimeSpan.FromSeconds(-1));
        rig.Source.Fault = item => item.Key == "cancelled" ? new OperationCanceledException("a timeout, not a shutdown") : null;

        using var metrics = new MetricsRecorder(rig.Name);
        var iteration = await rig.Engine.IterateAsync(Ct);

        Assert.Equal(["build:a", "build:cancelled", "build:z"], rig.Source.Processed);
        Assert.Equal(2, iteration.Processed);
        Assert.Equal(1, metrics.Count("bjarnoy.due.failures"));
        Assert.Equal(rig.Options.MinBackoff, iteration.Delay);
    }

    [Fact]
    public async Task A_cancellation_inside_a_scan_rebuilds_the_world_on_the_next_pass_instead_of_stopping_the_scheduler()
    {
        var rig = new Rig();
        rig.Source.ScanFault = new OperationCanceledException("a timeout, not a shutdown");

        await rig.Engine.IterateAsync(Ct);

        rig.Source.ScanFault = null;
        rig.Source.Scans.Clear();
        await rig.Engine.IterateAsync(Ct);
        Assert.Equal([(World, (string?)null)], rig.Source.Scans);
    }

    [Fact]
    public async Task A_shutdown_still_stops_the_iteration()
    {
        var rig = new Rig();
        rig.Add("build", "a", TimeSpan.FromSeconds(-1));
        using var shutdown = new CancellationTokenSource();
        rig.Source.Fault = _ =>
        {
            shutdown.Cancel();
            return new OperationCanceledException(shutdown.Token);
        };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => rig.Engine.IterateAsync(shutdown.Token));
    }

    [Fact]
    public async Task An_item_that_is_still_due_after_it_was_settled_counts_as_stuck_and_backs_off()
    {
        var rig = new Rig();
        rig.Add("starve", "s", TimeSpan.FromSeconds(-1));
        rig.Source.KeepAfterProcess = true;

        using var metrics = new MetricsRecorder(rig.Name);
        var first = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(1, metrics.Count("bjarnoy.due.stuck"));
        Assert.Equal(rig.Options.MinBackoff, first.Delay);

        // Not tried again while it waits.
        await rig.Engine.IterateAsync(Ct);
        Assert.Single(rig.Source.Processed);

        rig.Time.Advance(rig.Options.MinBackoff);
        var third = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(2, rig.Source.Processed.Count);
        Assert.Equal(TimeSpan.FromSeconds(10), third.Delay);
    }

    [Fact]
    public async Task A_failing_scan_is_counted_and_the_world_is_rebuilt_from_scratch_on_the_next_pass()
    {
        var rig = new Rig();
        using var metrics = new MetricsRecorder(rig.Name);
        rig.Source.ScanFault = new InvalidOperationException("db down");

        var failed = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(1, metrics.Count("bjarnoy.due.failures"));
        Assert.Equal(rig.Options.WakeCap, failed.Delay);

        rig.Source.ScanFault = null;
        rig.Add("build", "x", TimeSpan.FromSeconds(-1));
        var recovered = await rig.Engine.IterateAsync(Ct);
        Assert.Equal(1, recovered.Processed);
        Assert.Equal([null, null], rig.Source.Scans.Take(2).Select(s => s.Owner));
    }

    [Fact]
    public async Task Metrics_report_settled_items_with_their_lag_scans_and_what_is_pending()
    {
        var rig = new Rig();
        rig.Add("build", "one", TimeSpan.FromSeconds(-30));
        rig.Add("feast", "two", TimeSpan.FromHours(1));

        using var metrics = new MetricsRecorder(rig.Name);
        await rig.Engine.IterateAsync(Ct);

        Assert.Equal(1, metrics.Count("bjarnoy.due.settled"));
        Assert.Contains("build", metrics.TagValues("bjarnoy.due.settled", "kind"));
        Assert.Equal(30, metrics.Sum("bjarnoy.due.lag"), 3);
        Assert.Contains("full", metrics.TagValues("bjarnoy.due.scan_duration", "scope"));
        Assert.Contains("owner", metrics.TagValues("bjarnoy.due.scan_duration", "scope"));
        Assert.Equal(1, metrics.Gauge("bjarnoy.due.pending"));
    }

    [Fact]
    public async Task ProcessWorldAsync_scans_from_scratch_settles_everything_due_and_leaves_the_rest()
    {
        var rig = new Rig();
        rig.Add("build", "due", TimeSpan.FromSeconds(-1));
        rig.Add("build", "later", TimeSpan.FromHours(1));

        var settled = await rig.Engine.ProcessWorldAsync(World, Ct);

        Assert.Equal(1, settled);
        Assert.Equal(["build:due"], rig.Source.Processed);
        Assert.Equal(0, await rig.Engine.ProcessWorldAsync(World, Ct));
    }

    [Fact]
    public async Task The_hosted_loop_wakes_for_a_due_item_and_for_a_nudge()
    {
        var rig = new Rig();
        rig.Add("build", "soon", TimeSpan.FromMinutes(2));
        var scheduler = new DueScheduler<FakeSource>(
            rig.Engine, rig.Time, Microsoft.Extensions.Options.Options.Create(rig.Options), NullLogger<DueScheduler<FakeSource>>.Instance);
        await scheduler.StartAsync(Ct);
        try
        {
            await WaitUntilAsync(() => rig.Source.Scans.Count >= 1);
            Assert.Empty(rig.Source.Processed);

            // Due: the sleep ends when game time reaches the item (the fake clock moves, nothing else does).
            await WaitUntilAsync(() => AdvanceAndCheck(rig, TimeSpan.FromSeconds(30), () => rig.Source.Processed.Count == 1));

            // Nudge: a new item shows up in the database and an event says so; no time passes.
            var scans = rig.Source.Scans.Count;
            rig.Add("build", "nudged", TimeSpan.FromHours(1));
            rig.Nudges.Notify(new PushEvent(World, "a", PushKind.Settlement));
            await WaitUntilAsync(() => rig.Source.Scans.Count > scans);
            Assert.Contains((World, (string?)"a"), rig.Source.Scans.Skip(scans));
        }
        finally
        {
            await scheduler.StopAsync(CancellationToken.None);
        }
    }

    private static bool AdvanceAndCheck(Rig rig, TimeSpan step, Func<bool> done)
    {
        rig.Time.Advance(step);
        return done();
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "timed out waiting for the scheduler");
            await Task.Delay(20, Ct);
        }
    }

    /// <summary>Records the <c>Bjarnoy.Scheduling</c> measurements of one scheduler (by its name tag).</summary>
    private sealed class MetricsRecorder : IDisposable
    {
        private readonly MeterListener _listener = new();
        private readonly string _scheduler;
        private readonly List<(string Name, double Value, Dictionary<string, object?> Tags)> _measurements = [];

        public MetricsRecorder(string scheduler)
        {
            _scheduler = scheduler;
            _listener.InstrumentPublished = (instrument, listener) =>
            {
                if (instrument.Meter.Name == SchedulingMetrics.MeterName)
                {
                    listener.EnableMeasurementEvents(instrument);
                }
            };
            _listener.SetMeasurementEventCallback<long>((i, v, tags, _) => Record(i.Name, v, tags));
            _listener.SetMeasurementEventCallback<double>((i, v, tags, _) => Record(i.Name, v, tags));
            _listener.SetMeasurementEventCallback<int>((i, v, tags, _) => Record(i.Name, v, tags));
            _listener.Start();
        }

        private void Record(string name, double value, ReadOnlySpan<KeyValuePair<string, object?>> tags)
        {
            var dict = tags.ToArray().ToDictionary(t => t.Key, t => t.Value);
            if (dict.TryGetValue("scheduler", out var s) && (string?)s == _scheduler)
            {
                lock (_measurements)
                {
                    _measurements.Add((name, value, dict));
                }
            }
        }

        public double Count(string name)
        {
            lock (_measurements)
            {
                return _measurements.Count(m => m.Name == name);
            }
        }

        public double Sum(string name)
        {
            lock (_measurements)
            {
                return _measurements.Where(m => m.Name == name).Sum(m => m.Value);
            }
        }

        public IReadOnlyList<string?> TagValues(string name, string tag)
        {
            lock (_measurements)
            {
                return [.. _measurements.Where(m => m.Name == name && m.Tags.ContainsKey(tag)).Select(m => m.Tags[tag]?.ToString())];
            }
        }

        public double Gauge(string name)
        {
            _listener.RecordObservableInstruments();
            lock (_measurements)
            {
                return _measurements.Last(m => m.Name == name).Value;
            }
        }

        public void Dispose() => _listener.Dispose();
    }
}
