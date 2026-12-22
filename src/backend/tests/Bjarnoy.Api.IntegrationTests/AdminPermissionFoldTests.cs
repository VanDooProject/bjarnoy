using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>The pure part of the permission service: how assignments fold into levels per permission and world.</summary>
public sealed class AdminPermissionFoldTests
{
    private static readonly Guid WorldA = Guid.CreateVersion7();
    private static readonly Guid WorldB = Guid.CreateVersion7();
    private static readonly List<(Guid Id, string Name)> Worlds = [(WorldA, "daily-1"), (WorldB, "weekly-1")];

    private static AdminPermissionService.AssignmentRow Row(
        Dictionary<string, ApiKeyAccess> permissions, string[] patterns, Guid[]? worldIds = null, bool system = false) =>
        new(system, permissions, [.. worldIds ?? []], [.. patterns]);

    [Fact]
    public void A_star_assignment_grants_every_permission_in_all_worlds()
    {
        var result = AdminPermissionService.Fold(
            [Row(new() { ["admin.users"] = ApiKeyAccess.Read, ["admin.worlds"] = ApiKeyAccess.ReadWrite }, ["*"])], null);

        Assert.Equal(ApiKeyAccess.Read, result.LevelFor("admin.users", null));
        Assert.Equal(ApiKeyAccess.ReadWrite, result.LevelFor("admin.worlds", WorldA));
        Assert.Null(result.WorldsWith("admin.worlds", ApiKeyAccess.ReadWrite));
        Assert.False(result.IsSysadmin);
    }

    [Fact]
    public void A_limited_assignment_gives_world_scoped_permissions_only_in_its_worlds_and_drops_the_others()
    {
        var result = AdminPermissionService.Fold(
            [Row(new() { ["admin.users"] = ApiKeyAccess.ReadWrite, ["admin.worlds"] = ApiKeyAccess.Read }, ["daily-*"], [WorldB])],
            Worlds);

        Assert.Equal(ApiKeyAccess.None, result.LevelFor("admin.users", null));
        Assert.Equal(ApiKeyAccess.None, result.AllWorldsLevel("admin.worlds"));
        Assert.Equal(ApiKeyAccess.Read, result.LevelFor("admin.worlds", WorldA));
        Assert.Equal(ApiKeyAccess.Read, result.LevelFor("admin.worlds", WorldB));
        Assert.Equal(new HashSet<Guid> { WorldA, WorldB }, result.WorldsWith("admin.worlds", ApiKeyAccess.Read)!.ToHashSet());
        Assert.Empty(result.WorldsWith("admin.worlds", ApiKeyAccess.ReadWrite)!);
    }

    [Fact]
    public void The_highest_level_of_several_assignments_wins_per_world()
    {
        var result = AdminPermissionService.Fold(
            [
                Row(new() { ["admin.armies"] = ApiKeyAccess.Read }, [], [WorldA, WorldB]),
                Row(new() { ["admin.armies"] = ApiKeyAccess.ReadWrite }, [], [WorldA]),
            ],
            Worlds);

        Assert.Equal(ApiKeyAccess.ReadWrite, result.LevelFor("admin.armies", WorldA));
        Assert.Equal(ApiKeyAccess.Read, result.LevelFor("admin.armies", WorldB));
        Assert.Equal(ApiKeyAccess.ReadWrite, result.LevelAnywhere("admin.armies"));
    }

    [Fact]
    public void The_system_role_holds_every_admin_permission_and_is_sysadmin_only_for_all_worlds()
    {
        var everywhere = AdminPermissionService.Fold([Row([], ["*"], system: true)], null);
        Assert.True(everywhere.IsSysadmin);
        Assert.Equal(ApiKeyAccess.ReadWrite, everywhere.AllWorldsLevel("admin.roles"));
        Assert.Equal(ApiKeyAccess.ReadWrite, everywhere.AllWorldsLevel("admin.users.security"));

        var limited = AdminPermissionService.Fold([Row([], [], [WorldA], system: true)], Worlds);
        Assert.False(limited.IsSysadmin);
        Assert.Equal(ApiKeyAccess.None, limited.AllWorldsLevel("admin.roles"));
        Assert.Equal(ApiKeyAccess.ReadWrite, limited.LevelFor("admin.worlds", WorldA));
    }

    [Fact]
    public void A_world_level_already_held_everywhere_is_not_listed_per_world()
    {
        var result = AdminPermissionService.Fold(
            [
                Row(new() { ["admin.worlds"] = ApiKeyAccess.ReadWrite }, ["*"]),
                Row(new() { ["admin.worlds"] = ApiKeyAccess.Read }, [], [WorldA]),
            ],
            Worlds);

        Assert.Empty(result.WorldGrants("admin.worlds"));
        Assert.Equal(ApiKeyAccess.ReadWrite, result.LevelFor("admin.worlds", WorldA));
    }

    [Fact]
    public void An_unknown_permission_id_in_a_stored_role_is_ignored()
    {
        var result = AdminPermissionService.Fold([Row(new() { ["admin.nonsense"] = ApiKeyAccess.ReadWrite }, ["*"])], null);

        Assert.False(result.HasAny);
    }
}
