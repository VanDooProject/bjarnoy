using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Reporting a chat message to moderation — issue #41. Sending, reading and the
/// conversation lists are <see cref="ConversationEndpoints"/>. The route requires
/// authentication and goes through <see cref="ActiveUserEndpointFilter"/> so a
/// Locked/Banned account cannot report.
/// </summary>
public static class ChatEndpoints
{
    public static IEndpointRouteBuilder MapChatEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var messages = app.MapGroup("/api/v1/messages")
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Chat")
            .RequireAuthorization()
            .WithApiKeyFeature(ApiKeyFeature.Chat);

        messages.MapPost("/{messageId:guid}/report", Report)
            .WithName("ReportMessage")
            .WithSummary("Reports a message to moderation.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        return app;
    }

    private static Guid CallerId(ClaimsPrincipal principal) =>
        Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

    private static async Task<Results<Created<ReportResponse>, Ok<ReportResponse>, NotFound<ProblemDetails>>> Report(
        Guid messageId,
        ReportMessageRequest request,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var reporterId = CallerId(principal);
        var (outcome, report) = await conversations.ReportMessageAsync(reporterId, messageId, request.Reason, cancellationToken);

        if (outcome == ReportMessageOutcome.MessageNotVisible)
        {
            return TypedResults.NotFound(new ProblemDetails
            {
                Title = "No such message.",
                Status = StatusCodes.Status404NotFound,
            });
        }

        var response = ReportResponse.From(report!);
        return outcome == ReportMessageOutcome.AlreadyReported
            ? TypedResults.Ok(response)
            : TypedResults.Created($"/api/v1/admin/reports/{report!.Id}", response);
    }
}
