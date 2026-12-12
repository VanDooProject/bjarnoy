using System.Net.Http.Headers;
using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// An army that lands is settled by the army scheduler and pushed to both players without anyone reading it: the defender
/// holds only the SSE stream open and makes no REST call, yet is told about its settlement, its armies and the report.
/// </summary>
public class ArmyDuePushTests(AppHostFixture fixture)
{
    /// <summary>How long after landing the defender's stream may take to name every change (scheduler tick plus nudge interval, with margin).</summary>
    private static readonly TimeSpan PushDeadline = TimeSpan.FromSeconds(20);

    /// <summary>How long the edit's own events may take to reach a stream after the edit returned.</summary>
    private static readonly TimeSpan EditSettle = TimeSpan.FromSeconds(1);

    [Fact]
    public async Task A_landing_army_is_settled_and_pushed_to_attacker_and_defender_without_any_request()
    {
        var cancellationToken = new CancellationTokenSource(TimeSpan.FromMinutes(6)).Token;

        await fixture.ResetAsync(cancellationToken);
        var app = fixture.App;

        using var apiClient = app.CreateHttpClient("api");
        using var adminHttpClient = await LiveFrontendTestHelpers.LoginAsAdminAsync(app, fixture.ResourceNotifications, cancellationToken);

        var world = Assert.Single(
            (await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken))!);
        var (islandId, playerStart, rivalStart) =
            await RivalIslandWorld.ReseedAsync(apiClient, adminHttpClient, world, cancellationToken);

        var playerOwnerId = $"player_{Guid.NewGuid():N}";
        var rivalOwnerId = $"player_{Guid.NewGuid():N}";
        using var playerHttpClient = app.CreateHttpClient("api");
        using var rivalHttpClient = app.CreateHttpClient("api");

        var playerFound = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, playerStart.Q, playerStart.R, "Playertown", "Attacker", playerOwnerId),
            cancellationToken);
        playerFound.EnsureSuccessStatusCode();
        var playerSettlement = (await playerFound.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        var rivalFound = await rivalHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, rivalStart.Q, rivalStart.R, "Rivaltown", "Defender", rivalOwnerId),
            cancellationToken);
        rivalFound.EnsureSuccessStatusCode();
        var rivalSettlement = (await rivalFound.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        // The defender registers, claiming its settlement: players without an account never fight each other.
        var register = await rivalHttpClient.PostAsJsonAsync(
            "/api/v1/auth/register",
            new RegisterRequest($"rival{Guid.NewGuid():N}"[..20], "rival-password-1", rivalOwnerId),
            cancellationToken);
        register.EnsureSuccessStatusCode();
        var auth = (await register.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken))!;
        rivalHttpClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        rivalHttpClient.DefaultRequestHeaders.Add("X-Owner-Id", rivalOwnerId);
        playerHttpClient.DefaultRequestHeaders.Add("X-Owner-Id", playerOwnerId);

        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 50.0 },
            cancellationToken)).EnsureSuccessStatusCode();
        (await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/settlements/{playerSettlement.Id}/garrison",
            new AdjustGarrisonRequest("spearman", new HexPointRequest(playerSettlement.Q, playerSettlement.R), 10),
            cancellationToken)).EnsureSuccessStatusCode();

        var dispatch = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/settlements/{playerSettlement.Id}/armies",
            new DispatchArmyRequest(
                From: [new(new HexPointRequest(playerSettlement.Q, playerSettlement.R), [new UnitCountRequest("spearman", 10)])],
                Waypoints: null,
                Destination: null,
                Provisions: 50,
                Mission: "attack",
                TargetSettlementId: rivalSettlement.Id),
            cancellationToken);
        Assert.Equal(System.Net.HttpStatusCode.Created, dispatch.StatusCode);
        var army = (await dispatch.Content.ReadFromJsonAsync<ArmyResponse>(cancellationToken))!;

        // Both players only listen from here on: the streams are opened before the army lands and no REST call follows.
        using var defenderStream = await EventStream.OpenAsync(app, world.Id, rivalHttpClient.DefaultRequestHeaders, cancellationToken);
        using var attackerStream = await EventStream.OpenAsync(app, world.Id, playerHttpClient.DefaultRequestHeaders, cancellationToken);
        await defenderStream.WaitForAsync(["resync"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["resync"], PushDeadline, cancellationToken);

        // Landing 0.1 game minutes (six seconds) from now leaves time to tell the edit's own events apart from the battle's.
        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/armies/{army.Id}",
            new AdminEditArmyRequest(ArriveInMinutes: 0.1),
            cancellationToken)).EnsureSuccessStatusCode();

        // The edit's own save already told the streams about the army (and, for the defender, its settlement and armies): forget that.
        await attackerStream.WaitForAsync(["armies"], PushDeadline, cancellationToken);
        await Task.Delay(EditSettle, cancellationToken);
        defenderStream.Clear();
        attackerStream.Clear();

        // Only the battle can produce a report; what the landing changes for the defender's realm must come after it was cleared.
        await defenderStream.WaitForAsync(["reports"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["reports"], PushDeadline, cancellationToken);
        await defenderStream.WaitForAsync(["settlement", "armies"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["armies"], PushDeadline, cancellationToken);

        // The push is not the only thing that has to be true: one read at the end shows the defender the battle it was told about.
        var reports = await rivalHttpClient.GetFromJsonAsync<BattleReportResponse[]>(
            $"/api/v1/worlds/{world.Id}/reports", cancellationToken);
        var report = Assert.Single(reports!);
        Assert.Equal("attacker", report.Winner);
        Assert.Equal(rivalSettlement.Id, report.DefenderSettlementId);
    }
}
