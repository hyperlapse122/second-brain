namespace Mip;

/// <summary>Short-lived credentials the Worker sends with every request, in the <c>X-Mip-*</c> headers.</summary>
public sealed record MipAuth(string Identity, string ClientId, Dictionary<string, string> Tokens);

public sealed record DecryptResult(bool Protected, string Name, byte[] Data, string? Label = null);

public sealed record InspectedAttachment(string Name, byte[] Data);

public sealed record InspectResult(
    string BodyType,
    byte[] Body,
    IReadOnlyList<InspectedAttachment> Attachments,
    long? CodePage = null);

/// <summary>The JSON head of an <c>/inspect-rpmsg</c> frame; the parts follow it in this order.</summary>
public sealed record RpmsgFrameMeta(
    string BodyType,
    long BodyLength,
    IReadOnlyList<RpmsgFrameAttachment> Attachments,
    long? CodePage = null);

public sealed record RpmsgFrameAttachment(string Name, long Length);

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
