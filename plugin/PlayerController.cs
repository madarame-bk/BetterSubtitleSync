using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.BetterSubtitleSync;

[ApiController]
[Route("BetterSubtitleSync")]
public sealed class PlayerController : ControllerBase
{
    // The Web client loads this static resource before sign-in.
    [AllowAnonymous]
    [HttpGet("player.js")]
    [ResponseCache(Duration = 86400, Location = ResponseCacheLocation.Any)]
    public IActionResult GetPlayer()
    {
        var stream = typeof(Plugin).Assembly.GetManifestResourceStream("player.js");
        return stream is null ? NotFound() : File(stream, "text/javascript; charset=utf-8");
    }
}
