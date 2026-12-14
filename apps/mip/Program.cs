using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Mip;

// The Worker caps a file at 10 MB before it sends it; this leaves room without letting a request grow unbounded.
const long MaxRequestBytes = 16 * 1024 * 1024;

var builder = WebApplication.CreateBuilder(args);
if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ASPNETCORE_URLS")))
    builder.WebHost.UseUrls("http://0.0.0.0:8080");
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = MaxRequestBytes);
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
builder.Services.Configure<JsonOptions>(o => Json.Configure(o.SerializerOptions));
builder.Services.AddSingleton<TokenStore>();
builder.Services.AddSingleton<MipService>();

var app = builder.Build();
var json = app.Services.GetRequiredService<Microsoft.Extensions.Options.IOptions<JsonOptions>>().Value.SerializerOptions;

// Every failure leaves as the contract's { error, code, resource? } body.
app.Use(async (context, next) =>
{
    try
    {
        await next();
    }
    catch (Exception ex) when (!context.Response.HasStarted)
    {
        var error = ex as MipHttpException ?? ErrorMapper.Map(ex, null);
        context.Response.Headers.Remove(Transport.Protected);
        context.Response.StatusCode = error.Status;
        await context.Response.WriteAsJsonAsync(new ErrorResponse(error.Message, error.Code, error.Resource), json);
    }
});

app.MapGet("/health", () => Results.Text("ok"));

app.MapPost("/decrypt", async (HttpContext http, MipService mip) =>
{
    var auth = Transport.ReadAuth(http.Request.Headers);
    var name = Transport.ReadName(http.Request.Headers);
    var result = await mip.DecryptAsync(auth, name, await ReadBody(http.Request));
    Transport.WriteDecryptHeaders(http.Response.Headers, result);
    return Results.Bytes(result.Data, "application/octet-stream");
});

app.MapPost("/inspect-rpmsg", async (HttpContext http, MipService mip) =>
{
    var auth = Transport.ReadAuth(http.Request.Headers);
    var result = await mip.InspectRpmsgAsync(auth, await ReadBody(http.Request));
    http.Response.ContentType = Transport.RpmsgFrameType;
    await Transport.WriteRpmsgFrameAsync(http.Response.Body, result, json, length => http.Response.ContentLength = length);
});

app.Run();

static async Task<byte[]> ReadBody(HttpRequest http)
{
    try
    {
        using var buffer = http.ContentLength is { } length ? new MemoryStream((int)Math.Min(length, MaxRequestBytes)) : new MemoryStream();
        await http.Body.CopyToAsync(buffer);
        return buffer.Length > 0 ? buffer.ToArray() : throw Transport.BadRequest("The request body is empty.");
    }
    catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
    {
        throw new MipHttpException(413, ErrorCodes.Unsupported, "The request is larger than the 16 MB limit.");
    }
}

public static class Json
{
    public static void Configure(JsonSerializerOptions options)
    {
        options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        options.DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull;
        options.RespectNullableAnnotations = true;
        options.RespectRequiredConstructorParameters = true;
    }
}
