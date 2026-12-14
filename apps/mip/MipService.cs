using System.Collections.Concurrent;
using Microsoft.InformationProtection;
using Microsoft.InformationProtection.File;

namespace Mip;

/// <summary>
/// Wraps the MIP File SDK. One MipContext and FileProfile exist per client id (in practice one), and one FileEngine
/// per (client id, identity). All SDK state is in memory.
/// </summary>
public sealed class MipService : IDisposable
{
    private sealed record ProfileEntry(MipContext Context, IFileProfile Profile);

    private readonly TokenStore tokens;
    private readonly ILogger<MipService> log;
    private readonly string mipPath = Path.Combine(Path.GetTempPath(), "mip");
    private readonly ConcurrentDictionary<string, Lazy<Task<ProfileEntry>>> profiles = new();
    private readonly ConcurrentDictionary<(string, string), Lazy<Task<IFileEngine>>> engines = new();

    static MipService() => MIP.Initialize(MipComponent.File, null);

    public MipService(TokenStore tokens, ILogger<MipService> log)
    {
        this.tokens = tokens;
        this.log = log;
    }

    public async Task<DecryptResponse> DecryptAsync(DecryptRequest request, byte[] input)
    {
        using var scratch = new ScratchDir();
        var inputPath = scratch.Write(FileNames.Safe(request.Name, "input"), input);
        using var lease = tokens.Acquire(request.Auth);
        try
        {
            var profile = await ProfileFor(request.Auth.ClientId);
            if (!await IsProtectedAsync(request, profile, inputPath))
                return new DecryptResponse(false, request.Name, request.Data);

            var engine = await EngineFor(request.Auth);
            using var handler = await engine.CreateFileHandlerAsync(inputPath, inputPath, false);
            handler.RemoveProtection();
            var outputName = FileNames.Safe(handler.OutputFileName, FileNames.Safe(request.Name, "output"));
            var outputPath = Path.Combine(scratch.NewSubdirectory(), outputName);
            if (!await handler.CommitAsync(outputPath))
                throw new MipHttpException(500, ErrorCodes.Internal, "The SDK did not write the decrypted file.");
            return new DecryptResponse(true, outputName, Convert.ToBase64String(await File.ReadAllBytesAsync(outputPath)),
                LabelName(handler));
        }
        catch (Exception ex)
        {
            throw Failed(ex, lease.MissedResource);
        }
    }

    public async Task<InspectResponse> InspectRpmsgAsync(InspectRequest request, byte[] input)
    {
        using var scratch = new ScratchDir();
        var inputPath = scratch.Write("message.rpmsg", input);
        using var lease = tokens.Acquire(request.Auth);
        try
        {
            var engine = await EngineFor(request.Auth);
            using var handler = await engine.CreateFileHandlerAsync(inputPath, inputPath, false);
            using var inspector = await InspectAsync(handler);
            if (inspector is not IMsgInspector msg)
                throw new MipHttpException(422, ErrorCodes.NotProtected, "The file is not a protected message.");

            var attachments = (msg.Attachments ?? [])
                .Select(a => new InspectedAttachment(
                    FileNames.Safe(string.IsNullOrEmpty(a.LongName) ? a.Name : a.LongName, "attachment"),
                    Convert.ToBase64String(AttachmentBytes(a))))
                .ToList();
            return new InspectResponse(BodyTypeName(msg.BodyType), Convert.ToBase64String((msg.Body ?? []).ToArray()),
                attachments, msg.CodePage);
        }
        catch (Exception ex)
        {
            throw Failed(ex, lease.MissedResource);
        }
    }

    /// <summary>The SDK reports data that is not a readable message.rpmsg as an internal error.</summary>
    private static async Task<IFileInspector> InspectAsync(IFileHandler handler)
    {
        try
        {
            return await handler.InspectAsync();
        }
        catch (Microsoft.InformationProtection.Exceptions.InternalException ex)
        {
            throw new MipHttpException(422, ErrorCodes.Unsupported, "The data is not a readable message.rpmsg.", inner: ex);
        }
    }

    private MipHttpException Failed(Exception ex, string? missedResource)
    {
        var mapped = ErrorMapper.Map(ex, missedResource);
        if (mapped.Status >= 500) log.LogError(ex, "MIP operation failed");
        else log.LogWarning("MIP operation failed: {Code} {Type}: {Message}", mapped.Code, ex.GetType().Name, ex.Message);
        return mapped;
    }

    /// <summary>Checks the file without an engine, so unprotected files never need tokens. Formats the static check
    /// cannot read fall back to asking a handler.</summary>
    private async Task<bool> IsProtectedAsync(DecryptRequest request, ProfileEntry profile, string path)
    {
        try
        {
            return FileHandler.IsProtected(path, profile.Context, null);
        }
        catch (Exception ex) when (ErrorMapper.Map(ex, null).Code == ErrorCodes.Unsupported)
        {
            var engine = await EngineFor(request.Auth);
            using var handler = await engine.CreateFileHandlerAsync(path, path, false);
            return handler.Protection is not null;
        }
    }

    private Task<ProfileEntry> ProfileFor(string clientId) =>
        GetOrCreateAsync(profiles, clientId, () => CreateProfileAsync(clientId));

    private async Task<ProfileEntry> CreateProfileAsync(string clientId)
    {
        Directory.CreateDirectory(mipPath);
        var appInfo = new ApplicationInfo
        {
            ApplicationId = clientId,
            ApplicationName = "second-brain",
            ApplicationVersion = "1.0",
        };
        var configuration = new MipConfiguration(appInfo, mipPath, Microsoft.InformationProtection.LogLevel.Error, false, CacheStorageType.InMemory)
        {
            // A file count and size of zero turns the SDK's own log files off.
            LoggerConfigurationOverride = new LoggerConfiguration(0, 0, false),
            // Keep telemetry and audit events off the disk.
            DiagnosticOverride = new DiagnosticConfiguration
            {
                IsLocalCachingEnabled = false,
                IsTraceLoggingEnabled = false,
                IsMinimalTelemetryEnabled = true,
            },
        };
        var context = MIP.CreateMipContext(configuration);
        var profile = await MIP.LoadFileProfileAsync(
            new FileProfileSettings(context, CacheStorageType.InMemory, new AcceptConsentDelegate()));
        return new ProfileEntry(context, profile);
    }

    private Task<IFileEngine> EngineFor(MipAuth auth) =>
        GetOrCreateAsync(engines, (auth.ClientId.ToLowerInvariant(), auth.Identity.ToLowerInvariant()),
            () => CreateEngineAsync(auth));

    /// <summary>Creates a value once per key. A failed creation is forgotten so the next request retries.</summary>
    private static async Task<T> GetOrCreateAsync<TKey, T>(
        ConcurrentDictionary<TKey, Lazy<Task<T>>> cache, TKey key, Func<Task<T>> create) where TKey : notnull
    {
        var lazy = cache.GetOrAdd(key, _ => new Lazy<Task<T>>(create));
        try
        {
            return await lazy.Value;
        }
        catch
        {
            cache.TryRemove(new KeyValuePair<TKey, Lazy<Task<T>>>(key, lazy));
            throw;
        }
    }

    private async Task<IFileEngine> CreateEngineAsync(MipAuth auth)
    {
        var profile = await ProfileFor(auth.ClientId);
        var settings = new FileEngineSettings(Guid.NewGuid().ToString(), new StoreAuthDelegate(tokens, auth.Identity), "", "en-US")
        {
            Identity = new Identity(auth.Identity),
            // Decryption needs Rights Management only, so the engine skips labels and policy and never asks for the
            // policy token.
            ProtectionOnlyEngine = true,
            LoadSensitivityTypes = false,
            EnablePFile = true,
            CustomSettings = [new("enable_msg_file_type", "true")],
        };
        return await profile.Profile.AddEngineAsync(settings);
    }

    private static string? LabelName(IFileHandler handler)
    {
        try
        {
            return handler.Label?.Label?.Name;
        }
        catch
        {
            return null;
        }
    }

    private static byte[] AttachmentBytes(IMsgAttachmentData attachment)
    {
        if (attachment.Bytes is { Count: > 0 } bytes) return bytes.ToArray();
        if (attachment.Stream is null) return [];
        using var copy = new MemoryStream();
        attachment.Stream.CopyTo(copy);
        return copy.ToArray();
    }

    private static string BodyTypeName(BodyType type) => type switch
    {
        BodyType.HTML => "html",
        BodyType.RTF => "rtf",
        BodyType.TXT => "text",
        _ => "unknown",
    };

    public void Dispose()
    {
        foreach (var lazy in engines.Values)
            if (lazy.IsValueCreated && lazy.Value.IsCompletedSuccessfully) lazy.Value.Result.Dispose();
        foreach (var lazy in profiles.Values)
            if (lazy.IsValueCreated && lazy.Value.IsCompletedSuccessfully)
            {
                lazy.Value.Result.Profile.Dispose();
                lazy.Value.Result.Context.ShutDown();
            }
    }
}
