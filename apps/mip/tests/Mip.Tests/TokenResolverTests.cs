using Mip;
using Xunit;

public class TokenResolverTests
{
    private static readonly Dictionary<string, string> Tokens = new()
    {
        ["https://aadrm.com"] = "rms-token",
        ["https://syncservice.o365syncservice.com"] = "sync-token",
    };

    [Theory]
    [InlineData("https://aadrm.com", "rms-token")]
    [InlineData("https://aadrm.com/", "rms-token")]
    [InlineData("HTTPS://AADRM.COM/", "rms-token")]
    [InlineData("https://syncservice.o365syncservice.com/", "sync-token")]
    [InlineData("https://syncservice.o365syncservice.com/UnifiedPolicy.User.Read", "sync-token")]
    public void Matches_same_resource_or_host(string challenge, string expected) =>
        Assert.Equal(expected, TokenResolver.Resolve(Tokens, challenge));

    [Theory]
    [InlineData("https://api.aadrm.com")]
    [InlineData("https://3f0e1b8e.rms.eu.aadrm.com/")]
    public void Tenant_specific_rms_hosts_use_the_aadrm_token(string challenge) =>
        Assert.Equal("rms-token", TokenResolver.Resolve(Tokens, challenge));

    [Theory]
    [InlineData("https://graph.microsoft.com")]
    [InlineData("https://notaadrm.com")]
    [InlineData("https://aadrm.com.evil.example")]
    [InlineData("")]
    [InlineData(null)]
    public void Unknown_resources_do_not_match(string? challenge) =>
        Assert.Null(TokenResolver.Resolve(Tokens, challenge));

    [Fact]
    public void Keys_without_a_scheme_still_match()
    {
        var tokens = new Dictionary<string, string> { ["aadrm.com"] = "t" };
        Assert.Equal("t", TokenResolver.Resolve(tokens, "https://aadrm.com/"));
    }

    [Fact]
    public void Empty_token_values_are_ignored()
    {
        var tokens = new Dictionary<string, string> { ["https://aadrm.com"] = "" };
        Assert.Null(TokenResolver.Resolve(tokens, "https://aadrm.com"));
    }
}
