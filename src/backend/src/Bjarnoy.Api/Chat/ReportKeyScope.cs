using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Chat;

/// <summary>
/// Sharing a report and opening a shared one reach report data through the chat routes, so an API key needs the feature the
/// report's own endpoint needs (and the report's world, for a key limited to some worlds). A user's own login is unaffected.
/// </summary>
internal static class ReportKeyScope
{
    /// <summary>The feature that guards reading reports of <paramref name="kind"/>: trade reports have their own, the rest are army reports.</summary>
    public static string FeatureOf(InboxReportKind kind) =>
        kind == InboxReportKind.Trade ? ApiKeyFeature.Trade : ApiKeyFeature.Armies;

    /// <summary>Null when the request may touch the report; otherwise why an API key may not.</summary>
    public static string? Refusal(HttpContext context, InboxReportKind kind, Guid worldId)
    {
        ArgumentNullException.ThrowIfNull(context);

        if (ApiKeyContext.From(context) is not { } key)
        {
            return null;
        }

        var feature = FeatureOf(kind);
        if (key.AccessTo(feature) < ApiKeyAccess.Read)
        {
            return $"API key lacks {feature}:read.";
        }

        return key.AllWorlds || key.WorldIds.Contains(worldId) ? null : "API key is not allowed in this world.";
    }
}
