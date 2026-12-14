var builder = WebApplication.CreateBuilder(args);
if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ASPNETCORE_URLS")))
    builder.WebHost.UseUrls("http://0.0.0.0:8080");

var app = builder.Build();
app.MapGet("/health", () => Results.Text("ok"));
app.Run();
