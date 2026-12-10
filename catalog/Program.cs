using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Data.Sqlite;

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory,
});
builder.Services.AddWindowsService(options => options.ServiceName = "WeListCatalog");
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);

var path = builder.Configuration["Catalog:Database"];
if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path))
    throw new InvalidOperationException("Catalog__Database must be the absolute path to a verified SQLite snapshot.");

var token = builder.Configuration["Catalog:Token"];
if (token is null || token.Length != 64 || !token.All(Uri.IsHexDigit))
    throw new InvalidOperationException("Catalog__Token must be a 64-character random hexadecimal secret.");

var permitLimit = builder.Configuration.GetValue("Catalog:Readers", 4);
if (permitLimit is < 1 or > 32)
    throw new InvalidOperationException("Catalog__Readers must be between 1 and 32.");

var port = builder.Configuration.GetValue("Catalog:Port", 8787);
builder.WebHost.ConfigureKestrel(options =>
{
    options.Listen(IPAddress.Loopback, port, endpoint => endpoint.Protocols = HttpProtocols.Http1);
    options.Limits.MaxRequestBodySize = 4096;
    options.AddServerHeader = false;
});

var tokenDigest = SHA256.HashData(Encoding.UTF8.GetBytes(token));
var supplementPath = builder.Configuration["Catalog:Supplement"];
var supplement = string.IsNullOrWhiteSpace(supplementPath) ? null : CatalogSupplement.Load(supplementPath);
var catalog = new CatalogDatabase(path, supplement);
if (supplement is not null)
    catalog.GetSnapshot();
using var limiter = new ConcurrencyLimiter(new ConcurrencyLimiterOptions
{
    PermitLimit = permitLimit,
    QueueLimit = 96,
    QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
});
var app = builder.Build();
var logger = app.Logger;
long completedSearches = 0;

app.Use(async (context, next) =>
{
    var presented = context.Request.Headers.Authorization.ToString();
    if (!presented.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ||
        presented.Length != 71 ||
        !CryptographicOperations.FixedTimeEquals(tokenDigest, SHA256.HashData(Encoding.UTF8.GetBytes(presented[7..]))))
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return;
    }

    context.Response.Headers.CacheControl = "no-store";
    await next(context);
});

app.MapGet("/health/ready", () =>
{
    try
    {
        return Results.Ok(catalog.GetSnapshot());
    }
    catch (Exception error) when (error is SqliteException or InvalidOperationException)
    {
        logger.LogWarning("Catalog readiness check failed");
        return Results.StatusCode(503);
    }
});

app.MapPost("/v1/search", async (SearchInput? input, HttpContext context) =>
{
    if (input?.Query is not { } query || query.Trim().Length is < 2 or > 100)
        return Results.BadRequest(new { error = "INVALID_QUERY" });

    var started = TimeProvider.System.GetTimestamp();
    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
    deadline.CancelAfter(TimeSpan.FromMilliseconds(1500));
    try
    {
        using var permit = await limiter.AcquireAsync(1, deadline.Token);
        if (!permit.IsAcquired)
        {
            context.Response.Headers.RetryAfter = "1";
            logger.LogWarning("Catalog search overloaded");
            return Results.StatusCode(429);
        }

        deadline.Token.ThrowIfCancellationRequested();
        var recordings = catalog.Search(query, deadline.Token);
        var count = Interlocked.Increment(ref completedSearches);
        if (count % 100 == 0)
            logger.LogInformation("Catalog served {CompletedSearches} searches, last request took {ElapsedMs:F1} ms",
                count, TimeProvider.System.GetElapsedTime(started).TotalMilliseconds);
        return Results.Ok(new { recordings });
    }
    catch (OperationCanceledException)
    {
        context.Response.Headers.RetryAfter = "1";
        logger.LogWarning("Catalog search timed out or was cancelled");
        return Results.StatusCode(503);
    }
    catch (SqliteException error)
    {
        // Exception details can include SQL diagnostics. The numeric code is enough for logs.
        logger.LogWarning("Catalog search failed with SQLite code {Code}", error.SqliteErrorCode);
        context.Response.Headers.RetryAfter = "1";
        return Results.StatusCode(503);
    }
});

app.Run();

record SearchInput(string? Query);
