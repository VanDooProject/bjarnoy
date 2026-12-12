using System.Text;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Infrastructure.Tests;

/// <summary>Known answers from the RFCs, so the primitives cannot drift from what authenticator apps compute.</summary>
public sealed class TotpTests
{
    private static readonly byte[] Rfc6238Secret = Encoding.ASCII.GetBytes("12345678901234567890");

    // RFC 6238 Appendix B (SHA-1); the RFC lists 8 digits, an app shows the last 6.
    [Theory]
    [InlineData(59L, "287082")]
    [InlineData(1111111109L, "081804")]
    [InlineData(1111111111L, "050471")]
    [InlineData(1234567890L, "005924")]
    [InlineData(2000000000L, "279037")]
    [InlineData(20000000000L, "353130")]
    public void Compute_matches_the_RFC_6238_test_vectors(long unixSeconds, string expected)
    {
        var step = Totp.StepAt(DateTimeOffset.FromUnixTimeSeconds(unixSeconds));

        Assert.Equal(expected, Totp.Compute(Rfc6238Secret, step));
    }

    // RFC 4648 section 10 (padding left off, as authenticator apps expect).
    [Theory]
    [InlineData("", "")]
    [InlineData("f", "MY")]
    [InlineData("fo", "MZXQ")]
    [InlineData("foo", "MZXW6")]
    [InlineData("foob", "MZXW6YQ")]
    [InlineData("fooba", "MZXW6YTB")]
    [InlineData("foobar", "MZXW6YTBOI")]
    public void Base32_matches_the_RFC_4648_test_vectors_both_ways(string plain, string encoded)
    {
        var bytes = Encoding.ASCII.GetBytes(plain);

        Assert.Equal(encoded, Totp.ToBase32(bytes));
        Assert.Equal(bytes, Totp.FromBase32(encoded));
        Assert.Equal(bytes, Totp.FromBase32(encoded.ToLowerInvariant()));
    }

    [Fact]
    public void FindStep_accepts_one_step_either_side_and_nothing_beyond()
    {
        const long now = 1111111109L / Totp.StepSeconds;

        Assert.Equal(now, Totp.FindStep(Rfc6238Secret, "081804", now));
        Assert.Equal(now, Totp.FindStep(Rfc6238Secret, "081804", now - 1));
        Assert.Equal(now, Totp.FindStep(Rfc6238Secret, "081804", now + 1));
        Assert.Null(Totp.FindStep(Rfc6238Secret, "081804", now - 2));
        Assert.Null(Totp.FindStep(Rfc6238Secret, "081804", now + 2));
        Assert.Null(Totp.FindStep(Rfc6238Secret, "081805", now));
    }

    [Fact]
    public void A_wrong_length_code_never_matches()
    {
        Assert.Null(Totp.FindStep(Rfc6238Secret, "8180", 1111111109L / Totp.StepSeconds));
        Assert.Null(Totp.FindStep(Rfc6238Secret, "0818040", 1111111109L / Totp.StepSeconds));
    }
}
