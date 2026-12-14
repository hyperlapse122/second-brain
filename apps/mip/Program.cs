using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Mip;

const long MaxRequestBytes = 30 * 1024 * 1024;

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
        context.Response.StatusCode = error.Status;
        await context.Response.WriteAsJsonAsync(new ErrorResponse(error.Message, error.Code, error.Resource), json);
    }
});

app.MapGet("/health", () => Results.Text("ok"));

app.MapPost("/decrypt", async (HttpRequest http, MipService mip) =>
{
    var request = await ReadBody<DecryptRequest>(http, json);
    RequireAuth(request.Auth);
    if (string.IsNullOrWhiteSpace(request.Name)) throw BadRequest("name is required.");
    return Reply(await mip.DecryptAsync(request, DecodeBase64(request.Data)));
});

app.MapPost("/inspect-rpmsg", async (HttpRequest http, MipService mip) =>
{
    var request = await ReadBody<InspectRequest>(http, json);
    RequireAuth(request.Auth);
    return Reply(await mip.InspectRpmsgAsync(request, DecodeBase64(request.Data)));
});

app.Run();

IResult Reply<T>(T body) => Results.Json(body, json);

static MipHttpException BadRequest(string message) => new(400, ErrorCodes.Internal, message);

static void RequireAuth(MipAuth auth)
{
    if (string.IsNullOrWhiteSpace(auth.Identity)) throw BadRequest("auth.identity is required.");
    if (string.IsNullOrWhiteSpace(auth.ClientId)) throw BadRequest("auth.clientId is required.");
}

static byte[] DecodeBase64(string data)
{
    try
    {
        return Convert.FromBase64String(data);
    }
    catch (FormatException)
    {
        throw BadRequest("data is not valid base64.");
    }
}

static async Task<T> ReadBody<T>(HttpRequest http, JsonSerializerOptions json) where T : class
{
    try
    {
        return await http.ReadFromJsonAsync<T>(json) ?? throw BadRequest("The request body is empty.");
    }
    catch (JsonException ex)
    {
        throw BadRequest($"Invalid request body: {ex.Message}");
    }
    catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
    {
        throw new MipHttpException(413, ErrorCodes.Unsupported, "The request is larger than the 30 MB limit.");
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
