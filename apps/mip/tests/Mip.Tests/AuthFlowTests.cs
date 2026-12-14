using Microsoft.InformationProtection.Exceptions;
using Mip;
using Xunit;

public class AuthFlowTests
{
    private static MipAuth Auth(string identity, params (string, string)[] tokens) =>
        new(identity, "client", tokens.ToDictionary(t => t.Item1, t => t.Item2));

    [Fact]
    public void Delegate_returns_the_token_for_the_challenge_resource()
    {
        var store = new TokenStore();
        using var lease = store.Acquire(Auth("a@x.com", ("https://aadrm.com", "rms")));
        var sdk = new StoreAuthDelegate(store, "a@x.com");

        Assert.Equal("rms", sdk.AcquireToken(null!, "https://login", "https://api.aadrm.com/", ""));
        Assert.Null(lease.MissedResource);
    }

    [Fact]
    public void A_missing_token_is_recorded_and_surfaces_as_no_token_with_the_resource()
    {
        var store = new TokenStore();
        using var lease = store.Acquire(Auth("a@x.com", ("https://aadrm.com", "rms")));
        var sdk = new StoreAuthDelegate(store, "a@x.com");

        Assert.Equal("", sdk.AcquireToken(null!, "https://login", "https://syncservice.o365syncservice.com/", ""));

        var error = ErrorMapper.Map(new NoAuthTokenException("no token"), lease.MissedResource);
        Assert.Equal((401, "no_token", "https://syncservice.o365syncservice.com/"), (error.Status, error.Code, error.Resource));
    }

    [Fact]
    public void Tokens_do_not_leak_between_identities_or_outlive_the_lease()
    {
        var store = new TokenStore();
        var alice = new StoreAuthDelegate(store, "alice@x.com");
        var lease = store.Acquire(Auth("alice@x.com", ("https://aadrm.com", "alice-rms")));

        Assert.Equal("", new StoreAuthDelegate(store, "bob@x.com").AcquireToken(null!, "", "https://aadrm.com", ""));
        Assert.Equal("alice-rms", alice.AcquireToken(null!, "", "https://aadrm.com", ""));

        lease.Dispose();
        Assert.Equal("", alice.AcquireToken(null!, "", "https://aadrm.com", ""));
    }

    [Fact]
    public void Concurrent_requests_of_one_identity_share_tokens_until_the_last_lease_ends()
    {
        var store = new TokenStore();
        var sdk = new StoreAuthDelegate(store, "a@x.com");
        var first = store.Acquire(Auth("a@x.com", ("https://aadrm.com", "old")));
        var second = store.Acquire(Auth("a@x.com", ("https://aadrm.com", "new")));

        Assert.Equal("new", sdk.AcquireToken(null!, "", "https://aadrm.com", ""));
        first.Dispose();
        Assert.Equal("new", sdk.AcquireToken(null!, "", "https://aadrm.com", ""));
        second.Dispose();
        Assert.Equal("", sdk.AcquireToken(null!, "", "https://aadrm.com", ""));
    }

    [Fact]
    public void Identities_match_case_insensitively()
    {
        var store = new TokenStore();
        using var lease = store.Acquire(Auth("A@X.com", ("https://aadrm.com", "rms")));
        Assert.Equal("rms", new StoreAuthDelegate(store, "a@x.COM").AcquireToken(null!, "", "https://aadrm.com", ""));
    }
}

public class ErrorMapperTests
{
    [Fact]
    public void Access_denied_family_maps_to_403()
    {
        Assert.Equal((403, "access_denied"), Of(new AccessDeniedException("x")));
        Assert.Equal((403, "access_denied"), Of(new NoPermissionsException("x", "owner", "ref")));
    }

    [Fact]
    public void Unsupported_input_maps_to_422()
    {
        Assert.Equal((422, "unsupported"), Of(new NotSupportedOperationException("x")));
        Assert.Equal((422, "unsupported"), Of(new BadInputException("x")));
        Assert.Equal((422, "unsupported"), Of(new ContentFormatNotSupportedException("x")));
    }

    [Fact]
    public void Everything_else_is_internal()
    {
        Assert.Equal((500, "internal"), Of(new InternalException("x")));
        Assert.Equal((500, "internal"), Of(new InvalidOperationException("x")));
    }

    [Fact]
    public void A_missed_token_wins_over_the_exception_the_sdk_raised()
    {
        var error = ErrorMapper.Map(new AccessDeniedException("x"), "https://aadrm.com");
        Assert.Equal("no_token", error.Code);
        Assert.Equal("https://aadrm.com", error.Resource);
    }

    [Fact]
    public void Contract_errors_pass_through()
    {
        var original = new MipHttpException(413, "unsupported", "big");
        Assert.Same(original, ErrorMapper.Map(original, null));
    }

    private static (int, string) Of(Exception ex)
    {
        var error = ErrorMapper.Map(ex, null);
        return (error.Status, error.Code);
    }
}

public class FileNamesTests
{
    [Theory]
    [InlineData("report.pdf", "report.pdf")]
    [InlineData("../../etc/passwd", "passwd")]
    [InlineData("C:\\temp\\a.docx", "a.docx")]
    [InlineData("a.docx.pfile", "a.docx.pfile")]
    [InlineData("", "fallback")]
    [InlineData(null, "fallback")]
    [InlineData("..", "fallback")]
    public void Keeps_the_leaf_and_extension(string? name, string expected) =>
        Assert.Equal(expected, FileNames.Safe(name, "fallback"));
}
