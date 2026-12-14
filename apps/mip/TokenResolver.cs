namespace Mip;

/// <summary>
/// Picks the access token for the resource the MIP SDK asks for.
/// Order: exact match after normalisation, then same host, then any aadrm.com host for a tenant-specific
/// Rights Management host (for example https://api.aadrm.com or https://tenant.rms.eu.aadrm.com).
/// </summary>
public static class TokenResolver
{
    private const string RmsSuffix = "aadrm.com";

    public static string? Resolve(IReadOnlyDictionary<string, string> tokens, string? challengeResource)
    {
        if (string.IsNullOrWhiteSpace(challengeResource)) return null;

        var wanted = Normalize(challengeResource);
        var wantedHost = HostOf(challengeResource);

        foreach (var (key, token) in tokens)
            if (Normalize(key) == wanted && !string.IsNullOrEmpty(token)) return token;

        if (wantedHost is not null)
            foreach (var (key, token) in tokens)
                if (HostOf(key) == wantedHost && !string.IsNullOrEmpty(token)) return token;

        if (wantedHost is not null && IsRmsHost(wantedHost))
            foreach (var (key, token) in tokens)
                if (HostOf(key) is { } host && IsRmsHost(host) && !string.IsNullOrEmpty(token)) return token;

        return null;
    }

    private static bool IsRmsHost(string host) => host == RmsSuffix || host.EndsWith("." + RmsSuffix, StringComparison.Ordinal);

    private static string Normalize(string resource) => resource.Trim().TrimEnd('/').ToLowerInvariant();

    private static string? HostOf(string resource)
    {
        var text = resource.Trim();
        if (!text.Contains("://", StringComparison.Ordinal)) text = "https://" + text;
        return Uri.TryCreate(text, UriKind.Absolute, out var uri) ? uri.Host.ToLowerInvariant() : null;
    }
}
