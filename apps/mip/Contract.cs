namespace Mip;

/// <summary>Short-lived credentials the Worker sends with every request.</summary>
public sealed record MipAuth(string Identity, string ClientId, Dictionary<string, string> Tokens);

public sealed record DecryptRequest(MipAuth Auth, string Name, string Data);

public sealed record DecryptResponse(bool Protected, string Name, string Data, string? Label = null);

public sealed record InspectRequest(MipAuth Auth, string Data);

public sealed record InspectedAttachment(string Name, string Data);

public sealed record InspectResponse(
    string BodyType,
    string Body,
    IReadOnlyList<InspectedAttachment> Attachments,
    long? CodePage = null);

public static class ErrorCodes
{
    public const string NoToken = "no_token";
    public const string AccessDenied = "access_denied";
    public const string NotProtected = "not_protected";
    public const string Unsupported = "unsupported";
    public const string Internal = "internal";
}

public sealed record ErrorResponse(string Error, string Code, string? Resource = null);

/// <summary>An error that already carries its HTTP status and contract code.</summary>
public sealed class MipHttpException(int status, string code, string message, string? resource = null, Exception? inner = null)
    : Exception(message, inner)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public string? Resource { get; } = resource;
}
