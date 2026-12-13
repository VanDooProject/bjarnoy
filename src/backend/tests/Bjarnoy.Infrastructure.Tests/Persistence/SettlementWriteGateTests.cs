using Bjarnoy.Infrastructure.Persistence;

namespace Bjarnoy.Infrastructure.Tests.Persistence;

public sealed class SettlementWriteGateTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Requests_on_one_settlement_run_one_at_a_time_in_arrival_order()
    {
        var gate = new SettlementWriteGate();
        var settlement = Guid.NewGuid();
        var inside = 0;
        var maxInside = 0;
        var order = new List<int>();

        async Task Run(int i)
        {
            using var turn = await gate.EnterAsync(settlement, Ct);
            var now = Interlocked.Increment(ref inside);
            lock (order)
            {
                maxInside = Math.Max(maxInside, now);
                order.Add(i);
            }

            await Task.Delay(5, Ct);
            Interlocked.Decrement(ref inside);
        }

        // Started one after another, so each is queued before the next arrives.
        var runs = new List<Task>();
        for (var i = 0; i < 20; i++)
        {
            runs.Add(Run(i));
        }

        await Task.WhenAll(runs);

        Assert.Equal(1, maxInside);
        Assert.Equal(Enumerable.Range(0, 20), order);
        Assert.Equal(0, gate.ActiveSettlements);
    }

    [Fact]
    public async Task Different_settlements_do_not_wait_for_each_other()
    {
        var gate = new SettlementWriteGate();
        using var first = await gate.EnterAsync(Guid.NewGuid(), Ct);

        var other = gate.EnterAsync(Guid.NewGuid(), Ct);
        Assert.True(other.IsCompletedSuccessfully);
        (await other).Dispose();
    }

    [Fact]
    public async Task A_pass_through_gate_never_makes_anyone_wait()
    {
        var gate = SettlementWriteGate.PassThrough();
        var settlement = Guid.NewGuid();
        using var first = await gate.EnterAsync(settlement, Ct);

        var second = gate.EnterAsync(settlement, Ct);
        Assert.True(second.IsCompletedSuccessfully);
        (await second).Dispose();
        Assert.Equal(0, gate.ActiveSettlements);
    }

    [Fact]
    public async Task A_caller_that_gives_up_waiting_leaves_the_gate_clean()
    {
        var gate = new SettlementWriteGate();
        var settlement = Guid.NewGuid();
        var holder = await gate.EnterAsync(settlement, Ct);

        using var giveUp = new CancellationTokenSource();
        var waiting = gate.EnterAsync(settlement, giveUp.Token);
        await giveUp.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting);

        holder.Dispose();
        Assert.Equal(0, gate.ActiveSettlements);

        // The settlement is free again.
        using var next = await gate.EnterAsync(settlement, Ct);
        Assert.Equal(1, gate.ActiveSettlements);
    }
}
