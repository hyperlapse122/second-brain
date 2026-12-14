using System.Buffers.Binary;
using System.Buffers.Text;
using System.Text.Json;
using Microsoft.Extensions.Primitives;

namespace Mip;

/// <summary>
/// The wire format: a request body is the file's raw bytes and everything else travels in headers, so a file is
/// never base64-encoded on either side. See README.md.
/// </summary>
public static class Transport
{
    public const string Identity = "X-Mip-Identity";
    public const string ClientId = "X-Mip-Client-Id";
    public const string Tokens = "X-Mip-Tokens";
    public const string Name = "X-Mip-Name";
    public const string Protected = "X-Mip-Protected";
    public const string Label = "X-Mip-Label";
    public const string RpmsgFrameType = "application/x-mip-rpmsg-frame";

    public static MipAuth ReadAuth(IHeaderDictionary headers)
    {
        var identity = Required(headers, Identity);
        var clientId = Required(headers, ClientId);
        Dictionary<string, string>? tokens;
        try
        {
            tokens = JsonSerializer.Deserialize<Dictionary<string, string>>(Base64Url.DecodeFromChars(Required(headers, Tokens)));
        }
        catch (Exception ex) when (ex is FormatException or JsonException)
        {
            throw BadRequest($"{Tokens} is not base64url JSON of resource to token.");
        }
        return new MipAuth(identity, clientId, tokens ?? throw BadRequest($"{Tokens} is not an object."));
    }

    public static string ReadName(IHeaderDictionary headers)
    {
        var name = Uri.UnescapeDataString(Required(headers, Name));
        return string.IsNullOrWhiteSpace(name) ? throw BadRequest($"{Name} is empty.") : name;
    }

    public static void WriteDecryptHeaders(IHeaderDictionary headers, DecryptResult result)
    {
        headers[Protected] = result.Protected ? "true" : "false";
        headers[Name] = Uri.EscapeDataString(result.Name);
        if (!string.IsNullOrEmpty(result.Label)) headers[Label] = Uri.EscapeDataString(result.Label);
    }

    /// <summary>
    /// Writes an <c>/inspect-rpmsg</c> reply: a big-endian uint32 N, N bytes of UTF-8 JSON (<see cref="RpmsgFrameMeta"/>),
    /// then the body and each attachment back to back. <paramref name="contentLength"/> learns the frame's length
    /// before the first byte is written.
    /// </summary>
    public static async Task WriteRpmsgFrameAsync(Stream output, InspectResult result, JsonSerializerOptions json, Action<long>? contentLength = null)
    {
        var meta = JsonSerializer.SerializeToUtf8Bytes(
            new RpmsgFrameMeta(result.BodyType, result.Body.Length,
                result.Attachments.Select(a => new RpmsgFrameAttachment(a.Name, a.Data.Length)).ToList(), result.CodePage),
            json);
        contentLength?.Invoke(4L + meta.Length + result.Body.Length + result.Attachments.Sum(a => (long)a.Data.Length));
        var head = new byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(head, (uint)meta.Length);
        await output.WriteAsync(head);
        await output.WriteAsync(meta);
        await output.WriteAsync(result.Body);
        foreach (var attachment in result.Attachments) await output.WriteAsync(attachment.Data);
    }

    private static string Required(IHeaderDictionary headers, string name) =>
        headers.TryGetValue(name, out StringValues value) && !StringValues.IsNullOrEmpty(value) && !string.IsNullOrWhiteSpace(value.ToString())
            ? value.ToString()
            : throw BadRequest($"{name} is required.");

    public static MipHttpException BadRequest(string message) => new(400, ErrorCodes.Internal, message);
}
