using Microsoft.Extensions.Time.Testing;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// A clock the tests move by hand.
/// </summary>
/// <remarks>
/// Essential here rather than a convenience: the whole backend derives state
/// from elapsed time, so "what does this look like in six hours" is the
/// question most worth asking, and waiting six hours is not an option. The
/// legacy code could not be tested this way at all — it read a static
/// <c>Time.Now</c>.
/// </remarks>
/// <remarks>
/// A <see cref="FakeTimeProvider"/>, so timers and <c>Task.Delay(…, timeProvider)</c> fire when the test advances the clock
/// (the event stream's ping does).
/// </remarks>
public sealed class TestTimeProvider(DateTimeOffset start) : FakeTimeProvider(start)
{
    public new void Advance(TimeSpan by)
    {
        if (by < TimeSpan.Zero)
        {
            throw new ArgumentOutOfRangeException(nameof(by), by, "Tests should not rewind the clock.");
        }

        base.Advance(by);
    }
}
