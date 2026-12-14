namespace Bjarnoy.Infrastructure.Push;

/// <summary>The wait before retry number <c>attempt</c>: none at first, then 1 s doubling to 30 s, with jitter.</summary>
internal static class PushBackoff
{
    public static readonly TimeSpan Max = TimeSpan.FromSeconds(30);

    public static TimeSpan For(int attempt)
    {
        if (attempt <= 0)
        {
            return TimeSpan.Zero;
        }

        var seconds = Math.Min(Max.TotalSeconds, Math.Pow(2, Math.Min(attempt - 1, 10)));
        return TimeSpan.FromSeconds(seconds * (0.8 + (Random.Shared.NextDouble() * 0.4)));
    }
}
