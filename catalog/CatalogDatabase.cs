using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using SQLitePCL;

sealed partial class CatalogDatabase(string databasePath)
{
    private readonly string _connectionString = new SqliteConnectionStringBuilder
    {
        DataSource = databasePath,
        Mode = SqliteOpenMode.ReadOnly,
        DefaultTimeout = 1,
    }.ToString();

    public object GetSnapshot()
    {
        using var connection = new SqliteConnection(_connectionString);
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT snapshot, archive_sha256, row_count FROM catalog_metadata LIMIT 1";
        using var reader = command.ExecuteReader();
        if (!reader.Read())
            throw new InvalidOperationException("Catalog has no snapshot metadata.");
        return new { snapshot = reader.GetString(0), archiveSha256 = reader.GetString(1), rows = reader.GetInt64(2) };
    }

    public Recording[] Search(string query, CancellationToken cancellation)
    {
        var terms = Words(query);
        if (terms.Length == 0)
            return [];

        var phrase = string.Join(' ', terms);
        var exactPhrase = $"\"{phrase}\"";
        var typeahead = string.Join(" AND ", terms.Select((word, index) =>
            $"\"{word}\"{(index == terms.Length - 1 && word.Length >= 3 ? "*" : "")}"));
        using var connection = new SqliteConnection(_connectionString);
        connection.Open();
        // Microsoft.Data.Sqlite executes synchronously. SQLite can interrupt a long FTS scan.
        raw.sqlite3_progress_handler(connection.Handle!, 2000, _ => cancellation.IsCancellationRequested ? 1 : 0, null);
        try
        {
            var candidates = ReadCandidates(connection, exactPhrase, phrase, cancellation);
            if (typeahead != exactPhrase)
                candidates.AddRange(ReadCandidates(connection, typeahead, phrase, cancellation));
            return candidates.OrderByDescending(row => row.Relevance)
                .ThenBy(row => row.Score)
                .ThenBy(row => row.Track.RecordingMbid, StringComparer.Ordinal)
                .DistinctBy(row => row.Track.RecordingMbid)
                .Take(10)
                .Select(row => row.Track)
                .ToArray();
        }
        catch (SqliteException) when (cancellation.IsCancellationRequested)
        {
            throw new OperationCanceledException(cancellation);
        }
        finally
        {
            raw.sqlite3_progress_handler(connection.Handle!, 0, null, null);
        }
    }

    private static List<(Recording Track, int Relevance, double Score)> ReadCandidates(
        SqliteConnection connection, string match, string query, CancellationToken cancellation)
    {
        using var command = connection.CreateCommand();
        // Bound posting-list reads before ranking so common prefixes do not sort the whole catalog.
        command.CommandText = """
            WITH matches AS MATERIALIZED (
                SELECT rowid FROM recording_search WHERE recording_search MATCH $match LIMIT 160
            )
            SELECT mbid, title, artist, release_mbid, score
            FROM matches JOIN recordings ON recordings.id = matches.rowid
            """;
        command.Parameters.AddWithValue("$match", match);
        using var reader = command.ExecuteReader();
        var candidates = new List<(Recording Track, int Relevance, double Score)>();
        while (reader.Read())
        {
            cancellation.ThrowIfCancellationRequested();
            var track = new Recording(reader.GetString(0), reader.GetString(1), reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3));
            candidates.Add((track, Relevance(track, query), reader.GetDouble(4)));
        }
        return candidates;
    }

    private static int Relevance(Recording track, string query)
    {
        var title = string.Join(' ', Words(track.Title));
        if (title == query)
            return 4;
        var artist = Words(track.Artist);
        var artistName = string.Join(' ', artist);
        if (artistName == query)
            return 3;
        var padded = $" {query} ";
        var exactTitle = $" {title} ";
        if (title.Length != 0 && padded.Contains(exactTitle, StringComparison.Ordinal))
        {
            var remainder = padded.Replace(exactTitle, " ", StringComparison.Ordinal);
            return Words(remainder).All(word => artist.Contains(word, StringComparer.Ordinal)) ? 3 : 1;
        }
        if (title.StartsWith(query, StringComparison.Ordinal) || artistName.StartsWith(query, StringComparison.Ordinal))
            return 2;
        return 0;
    }

    private static string[] Words(string value)
    {
        var normalized = new StringBuilder();
        foreach (var rune in value.Normalize(NormalizationForm.FormD).ToLowerInvariant().EnumerateRunes())
        {
            if (Rune.GetUnicodeCategory(rune) != UnicodeCategory.NonSpacingMark)
                normalized.Append(rune);
        }
        return WordPattern().Matches(normalized.ToString()).Select(match => match.Value).ToArray();
    }

    [GeneratedRegex("[\\p{L}\\p{N}]+")]
    private static partial Regex WordPattern();
}

sealed record Recording(string RecordingMbid, string Title, string Artist, string? ReleaseMbid);
