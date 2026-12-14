namespace Mip;

public static class FileNames
{
    /// <summary>The SDK picks formats by extension, so keep the extension and drop any directory part.</summary>
    public static string Safe(string? name, string fallback)
    {
        var leaf = Path.GetFileName((name ?? "").Replace('\\', '/'));
        foreach (var bad in Path.GetInvalidFileNameChars()) leaf = leaf.Replace(bad, '_');
        return string.IsNullOrWhiteSpace(leaf) || leaf is "." or ".." ? fallback : leaf;
    }
}

/// <summary>A private temp directory that is always removed.</summary>
public sealed class ScratchDir : IDisposable
{
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("mip-");

    public string Write(string name, byte[] data)
    {
        var path = Path.Combine(root.FullName, name);
        File.WriteAllBytes(path, data);
        return path;
    }

    public string NewSubdirectory() => root.CreateSubdirectory(Guid.NewGuid().ToString("N")).FullName;

    public void Dispose()
    {
        try { root.Delete(true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}
