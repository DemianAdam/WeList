using System.Security.Cryptography;
using System.Text.Json;

sealed record CatalogSupplement(string Version, string Snapshot, SupplementTrack[] Tracks)
{
    public string Sha256 { get; private set; } = "";

    public static CatalogSupplement Load(string path)
    {
        if (!Path.IsPathFullyQualified(path) || new FileInfo(path).Length > 1024 * 1024)
            throw new InvalidOperationException("Expected an absolute path to a supplement of at most 1 MiB.");

        var bytes = File.ReadAllBytes(path);
        var supplement = JsonSerializer.Deserialize<CatalogSupplement>(bytes, JsonSerializerOptions.Web);
        if (supplement is null || string.IsNullOrWhiteSpace(supplement.Version) ||
            string.IsNullOrWhiteSpace(supplement.Snapshot) || supplement.Tracks is not { Length: <= 200 } ||
            supplement.Tracks.Any(track => track is null || !track.IsValid()) ||
            supplement.Tracks.Select(track => track.Id).Distinct().Count() != supplement.Tracks.Length ||
            supplement.Tracks.Select(track => track.RecordingId).Distinct().Count() != supplement.Tracks.Length)
            throw new InvalidOperationException("Invalid catalog supplement.");

        supplement.Sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes));
        return supplement;
    }
}

sealed record SupplementTrack(Guid Id, string Title, string Artist, string Source, Guid? MusicBrainzMbid)
{
    public string[] SearchWords { get; } = CatalogDatabase.Words($"{Title} {Artist}");
    public string RecordingId => MusicBrainzMbid?.ToString("D") ?? $"welist:{Id:D}";

    public bool IsValid() =>
        Id != Guid.Empty && MusicBrainzMbid != Guid.Empty &&
        !string.IsNullOrWhiteSpace(Title) && Title.Length <= 300 &&
        !string.IsNullOrWhiteSpace(Artist) && Artist.Length <= 300 &&
        CatalogDatabase.Words(Title).Length > 0 && CatalogDatabase.Words(Artist).Length > 0 &&
        Uri.TryCreate(Source, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps;
}
