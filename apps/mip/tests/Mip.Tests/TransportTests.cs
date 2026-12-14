using System.Buffers.Binary;
using System.Buffers.Text;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Mip;
using Xunit;

public class TransportTests
{
    private static readonly JsonSerializerOptions JsonOptions = Configured();

    private static JsonSerializerOptions Configured()
    {
        var options = new JsonSerializerOptions();
        Json.Configure(options);
        return options;
    }

    private static HeaderDictionary Headers(string tokensJson = """{"https://aadrm.com":"rms"}""") => new()
    {
        [Transport.Identity] = "ann@contoso.com",
        [Transport.ClientId] = "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79",
        [Transport.Tokens] = Base64Url.EncodeToString(Encoding.UTF8.GetBytes(tokensJson)),
        [Transport.Name] = Uri.EscapeDataString("보고서 1.docx.pfile"),
    };

    [Fact]
    public void Reads_the_auth_and_the_uri_encoded_name_from_headers()
    {
        var headers = Headers();
        var auth = Transport.ReadAuth(headers);

        Assert.Equal(("ann@contoso.com", "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79"), (auth.Identity, auth.ClientId));
        Assert.Equal(new Dictionary<string, string> { ["https://aadrm.com"] = "rms" }, auth.Tokens);
        Assert.Equal("보고서 1.docx.pfile", Transport.ReadName(headers));
    }

    [Theory]
    [InlineData("X-Mip-Identity")]
    [InlineData("X-Mip-Client-Id")]
    [InlineData("X-Mip-Tokens")]
    public void A_missing_auth_header_is_a_400(string header)
    {
        var headers = Headers();
        headers.Remove(header);
        var error = Assert.Throws<MipHttpException>(() => Transport.ReadAuth(headers));
        Assert.Equal((400, "internal"), (error.Status, error.Code));
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("""["a"]""")]
    [InlineData("null")]
    public void Tokens_that_are_not_a_resource_map_are_a_400(string tokensJson)
    {
        var error = Assert.Throws<MipHttpException>(() => Transport.ReadAuth(Headers(tokensJson)));
        Assert.Equal(400, error.Status);
    }

    [Fact]
    public void Decrypt_headers_carry_the_flag_and_encode_the_name_and_label()
    {
        var headers = new HeaderDictionary();
        Transport.WriteDecryptHeaders(headers, new DecryptResult(true, "보고서.docx", [], "기밀"));
        Assert.Equal("true", headers[Transport.Protected]);
        Assert.Equal("보고서.docx", Uri.UnescapeDataString(headers[Transport.Name]!));
        Assert.Equal("기밀", Uri.UnescapeDataString(headers[Transport.Label]!));

        var plain = new HeaderDictionary();
        Transport.WriteDecryptHeaders(plain, new DecryptResult(false, "a.txt", []));
        Assert.Equal("false", plain[Transport.Protected]);
        Assert.False(plain.ContainsKey(Transport.Label));
    }

    [Fact]
    public async Task The_rpmsg_frame_is_a_length_prefixed_json_head_then_the_parts_in_order()
    {
        var result = new InspectResult("html", Encoding.UTF8.GetBytes("<p>x</p>"),
            [new InspectedAttachment("내부.txt", Encoding.UTF8.GetBytes("in")), new InspectedAttachment("empty", [])], 949);
        using var output = new MemoryStream();
        long? declared = null;
        await Transport.WriteRpmsgFrameAsync(output, result, JsonOptions, length => declared = length);
        var frame = output.ToArray();

        Assert.Equal(frame.Length, declared);
        var metaLength = (int)BinaryPrimitives.ReadUInt32BigEndian(frame);
        using var meta = JsonDocument.Parse(frame.AsMemory(4, metaLength));
        Assert.Equal("""{"bodyType":"html","bodyLength":8,"attachments":[{"name":"내부.txt","length":2},{"name":"empty","length":0}],"codePage":949}""",
            JsonSerializer.Serialize(meta.RootElement, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        Assert.Equal("<p>x</p>in", Encoding.UTF8.GetString(frame, 4 + metaLength, frame.Length - 4 - metaLength));
    }

    [Fact]
    public async Task A_frame_without_a_code_page_omits_it()
    {
        using var output = new MemoryStream();
        await Transport.WriteRpmsgFrameAsync(output, new InspectResult("text", [], []), JsonOptions);
        var frame = output.ToArray();
        var meta = Encoding.UTF8.GetString(frame, 4, (int)BinaryPrimitives.ReadUInt32BigEndian(frame));
        Assert.DoesNotContain("codePage", meta);
    }
}
