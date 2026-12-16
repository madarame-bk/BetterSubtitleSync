using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;

namespace Jellyfin.Plugin.BetterSubtitleSync;

// Inject the player script without writing to Jellyfin's web directory.
internal sealed class WebClientFilter : IStartupFilter
{
    private static readonly string ScriptTag =
        $"<script defer src=\"../BetterSubtitleSync/player.js?v={typeof(Plugin).Assembly.GetName().Version}\"></script>";

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use(LoadPlayerAsync);
        next(app);
    };

    private static Task LoadPlayerAsync(HttpContext context, RequestDelegate next)
    {
        var path = context.Request.Path.Value;
        if (HttpMethods.IsGet(context.Request.Method) && path is not null &&
            (path.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase) ||
             path.EndsWith("/web/", StringComparison.OrdinalIgnoreCase)))
        {
            return RewriteIndexAsync(context, next);
        }

        return next(context);
    }

    private static async Task RewriteIndexAsync(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        var response = context.Response;
        var originalBody = response.Body;
        using var buffer = new MemoryStream();

        // The static file ETag ignores plugin updates. Request the full HTML.
        string[] names = ["Accept-Encoding", "If-None-Match", "If-Modified-Since", "Range"];
        var headers = names.Where(request.Headers.ContainsKey)
            .ToDictionary(name => name, name => request.Headers[name]);
        try
        {
            foreach (var name in headers.Keys)
            {
                request.Headers.Remove(name);
            }

            response.Body = buffer;
            await next(context);
        }
        finally
        {
            response.Body = originalBody;
            foreach (var (name, value) in headers)
            {
                request.Headers[name] = value;
            }
        }

        if (!response.HasStarted && response.StatusCode == StatusCodes.Status200OK &&
            response.ContentType?.StartsWith("text/html", StringComparison.OrdinalIgnoreCase) == true &&
            !response.Headers.ContainsKey("Content-Encoding"))
        {
            var html = Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
            var end = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
            if (end >= 0 && !html.Contains("../BetterSubtitleSync/player.js", StringComparison.Ordinal))
            {
                var bytes = Encoding.UTF8.GetBytes(html.Insert(end, ScriptTag));
                response.ContentLength = bytes.Length;
                response.Headers.Remove("ETag");
                response.Headers.Remove("Last-Modified");
                response.Headers.Remove("Accept-Ranges");
                response.Headers.CacheControl = "no-store";
                await originalBody.WriteAsync(bytes, context.RequestAborted);
                return;
            }
        }

        buffer.Position = 0;
        await buffer.CopyToAsync(originalBody, context.RequestAborted);
    }
}
